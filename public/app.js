const socket = io({
    transports: ["websocket", "polling"],
    reconnection: true,
    reconnectionAttempts: Infinity,
    timeout: 10000
});

const canvas = document.querySelector("#board");
const ctx = canvas.getContext("2d", { alpha: true });
const joinOverlay = document.querySelector("#join-overlay");
const joinForm = document.querySelector("#join-form");
const joinButton = document.querySelector("#join-button");
const joinError = document.querySelector("#join-error");
const displayNameInput = document.querySelector("#display-name");
const roomInput = document.querySelector("#room-input");
const newRoomButton = document.querySelector("#new-room");
const roomCode = document.querySelector("#room-code");
const copyLinkButton = document.querySelector("#copy-link");
const connectionDot = document.querySelector("#connection-dot");
const connectionText = document.querySelector("#connection-text");
const avatars = document.querySelector("#avatars");
const remoteCursorLayer = document.querySelector("#remote-cursors");
const undoButton = document.querySelector("#undo");
const redoButton = document.querySelector("#redo");
const clearButton = document.querySelector("#clear");
const downloadButton = document.querySelector("#download");
const widthInput = document.querySelector("#stroke-width");
const widthPreview = document.querySelector("#width-preview");
const customColor = document.querySelector("#custom-color");
const customColorLabel = document.querySelector(".custom-color");
const toolButtons = Array.from(document.querySelectorAll("[data-tool]"));
const colorButtons = Array.from(document.querySelectorAll("[data-color]"));
const toast = document.querySelector("#toast");
const liveRegion = document.querySelector("#live-region");

const ICE_CONFIGURATION = {
    iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun.cloudflare.com:3478" }
    ]
};

const allowedOperations = new Set([
    "stroke:add",
    "history:undo",
    "history:redo",
    "board:clear"
]);

const peerColors = ["#3867f4", "#168f7a", "#eb5a46", "#8b5cf6", "#d97706", "#0891b2"];
const peers = new Map();
const operationLog = new Map();
const previews = new Map();
const cursorElements = new Map();

let board = BoardState.materialize([]);
let roomId = "";
let displayName = "";
let joined = false;
let actorId = makeId();
let lamport = 0;
let activeTool = "pencil";
let activeColor = "#1b2333";
let activeStroke = null;
let activePointerId = null;
let canvasWidth = window.innerWidth;
let canvasHeight = window.innerHeight;
let pixelRatio = 1;
let renderQueued = false;
let cursorQueued = false;
let pendingCursor = null;
let toastTimer = null;

function makeId() {
    if(window.crypto && typeof window.crypto.randomUUID === "function") {
        return window.crypto.randomUUID();
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function makeRoomCode() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = new Uint8Array(8);
    window.crypto.getRandomValues(bytes);
    let value = "";
    for(const byte of bytes) value += alphabet[byte % alphabet.length];
    return `${value.slice(0, 4)}-${value.slice(4)}`;
}

function cleanRoom(value) {
    return String(value || "")
        .toUpperCase()
        .replace(/[^A-Z0-9-]/g, "")
        .slice(0, 24);
}

function cleanName(value) {
    return String(value || "Guest")
        .replace(/[<>]/g, "")
        .trim()
        .slice(0, 32) || "Guest";
}

function colorFor(value) {
    let hash = 0;
    const text = String(value || "peer");
    for(let i = 0; i < text.length; i++) {
        hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
    }
    return peerColors[Math.abs(hash) % peerColors.length];
}

function initials(value) {
    const words = cleanName(value).split(/\s+/).filter(Boolean);
    if(words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase();
}

function showToast(message) {
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 2200);
}

function announce(message) {
    liveRegion.textContent = "";
    requestAnimationFrame(() => {
        liveRegion.textContent = message;
    });
}

function updatePresence() {
    avatars.innerHTML = "";

    if(joined) {
        avatars.appendChild(makeAvatar(displayName, actorId, "You"));
    }

    for(const peer of peers.values()) {
        avatars.appendChild(makeAvatar(peer.name || "Guest", peer.actorId || peer.id));
    }

    const openPeers = Array.from(peers.values()).filter((peer) => {
        return peer.channel && peer.channel.readyState === "open";
    }).length;

    connectionDot.className = "status-dot";

    if(!joined) {
        connectionText.textContent = socket.connected ? "Ready to join" : "Connecting";
        connectionDot.classList.add("connecting");
    }
    else if(!socket.connected) {
        connectionText.textContent = "Reconnecting";
        connectionDot.classList.add("connecting");
    }
    else if(openPeers === 0) {
        connectionText.textContent = "Waiting for a peer";
        connectionDot.classList.add("connecting");
    }
    else {
        connectionText.textContent = `${openPeers} peer${openPeers === 1 ? "" : "s"} connected`;
        connectionDot.classList.add("connected");
    }
}

function makeAvatar(name, key, title) {
    const item = document.createElement("span");
    item.className = "avatar";
    item.style.setProperty("--avatar", colorFor(key));
    item.textContent = initials(name);
    item.title = title ? `${name} (${title})` : name;
    return item;
}

function waitForSocket() {
    if(socket.connected) return Promise.resolve();

    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            cleanup();
            reject(new Error("The signaling server did not respond. Please try again."));
        }, 10000);

        function cleanup() {
            clearTimeout(timer);
            socket.off("connect", onConnect);
            socket.off("connect_error", onError);
        }

        function onConnect() {
            cleanup();
            resolve();
        }

        function onError() {
            cleanup();
            reject(new Error("Could not reach the signaling server."));
        }

        socket.once("connect", onConnect);
        socket.once("connect_error", onError);
    });
}

function registerRoom() {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Joining the room timed out.")), 10000);
        socket.emit("room:join", { roomId, name: displayName }, (response) => {
            clearTimeout(timer);
            if(!response || response.ok !== true) {
                reject(new Error(response && response.error ? response.error : "Could not join this room."));
                return;
            }
            resolve(response);
        });
    });
}

async function joinWorkspace() {
    joinError.textContent = "";
    joinButton.disabled = true;

    roomId = cleanRoom(roomInput.value);
    displayName = cleanName(displayNameInput.value);

    if(roomId.length < 4) {
        joinError.textContent = "Use a room code with at least 4 characters.";
        joinButton.disabled = false;
        return;
    }

    try {
        await waitForSocket();
        closeAllPeers();
        const response = await registerRoom();

        joined = true;
        localStorage.setItem("canvasroom-name", displayName);
        const url = new URL(window.location.href);
        url.searchParams.set("room", roomId);
        window.history.replaceState({}, "", url);
        roomCode.textContent = roomId;
        joinOverlay.classList.add("hidden");
        updatePresence();

        for(const peer of response.peers || []) {
            startOffer(peer);
        }

        announce(`Joined room ${roomId}`);
    }
    catch(error) {
        joinError.textContent = error.message || "Unable to join the room.";
    }
    finally {
        joinButton.disabled = false;
    }
}

async function rejoinAfterReconnect() {
    if(!joined || !roomId) return;

    try {
        closeAllPeers();
        const response = await registerRoom();
        for(const peer of response.peers || []) {
            startOffer(peer);
        }
        updatePresence();
    }
    catch(error) {
        showToast("Reconnection failed. Retrying…");
    }
}

function ensurePeer(info) {
    if(!info || !info.id || info.id === socket.id) return null;

    const existing = peers.get(info.id);
    if(existing) {
        if(info.name) existing.name = cleanName(info.name);
        updatePresence();
        return existing;
    }

    const pc = new RTCPeerConnection(ICE_CONFIGURATION);
    const peer = {
        id: info.id,
        name: cleanName(info.name),
        actorId: null,
        pc,
        channel: null,
        pendingIce: [],
        pendingMessages: [],
        disconnectTimer: null
    };

    peers.set(peer.id, peer);

    pc.onicecandidate = (event) => {
        if(!event.candidate) return;
        socket.emit("signal", {
            target: peer.id,
            candidate: event.candidate
        });
    };

    pc.ondatachannel = (event) => {
        attachChannel(peer, event.channel);
    };

    pc.onconnectionstatechange = () => {
        const state = pc.connectionState;
        if(state === "connected") {
            clearTimeout(peer.disconnectTimer);
        }
        if(state === "failed" || state === "closed") {
            removePeer(peer.id);
        }
        if(state === "disconnected") {
            clearTimeout(peer.disconnectTimer);
            peer.disconnectTimer = setTimeout(() => {
                if(peer.pc.connectionState === "disconnected") removePeer(peer.id);
            }, 8000);
        }
        updatePresence();
    };

    updatePresence();
    return peer;
}

async function startOffer(info) {
    const peer = ensurePeer(info);
    if(!peer || peer.pc.signalingState === "closed") return;

    try {
        const channel = peer.pc.createDataChannel("canvasroom", {
            ordered: true
        });
        attachChannel(peer, channel);

        const offer = await peer.pc.createOffer();
        await peer.pc.setLocalDescription(offer);
        socket.emit("signal", {
            target: peer.id,
            description: peer.pc.localDescription
        });
    }
    catch(error) {
        console.error("Offer failed", error);
        removePeer(peer.id);
    }
}

async function handleSignal(payload) {
    if(!payload || !payload.from) return;
    const peer = ensurePeer({ id: payload.from, name: payload.name });
    if(!peer) return;

    try {
        if(payload.description) {
            const description = payload.description;
            await peer.pc.setRemoteDescription(description);
            await flushPendingIce(peer);

            if(description.type === "offer") {
                const answer = await peer.pc.createAnswer();
                await peer.pc.setLocalDescription(answer);
                socket.emit("signal", {
                    target: peer.id,
                    description: peer.pc.localDescription
                });
            }
        }

        if(payload.candidate) {
            if(peer.pc.remoteDescription) {
                await peer.pc.addIceCandidate(payload.candidate);
            }
            else {
                peer.pendingIce.push(payload.candidate);
            }
        }
    }
    catch(error) {
        console.error("Signaling failed", error);
    }
}

async function flushPendingIce(peer) {
    const candidates = peer.pendingIce.splice(0);
    for(const candidate of candidates) {
        try {
            await peer.pc.addIceCandidate(candidate);
        }
        catch(error) {
            console.error("ICE candidate failed", error);
        }
    }
}

function attachChannel(peer, channel) {
    if(peer.channel && peer.channel !== channel) {
        try { peer.channel.close(); } catch(error) { /* already closed */ }
    }

    peer.channel = channel;
    channel.binaryType = "arraybuffer";
    channel.bufferedAmountLowThreshold = 65536;

    channel.onopen = () => {
        sendToPeer(peer, {
            type: "hello",
            actorId,
            name: displayName,
            color: colorFor(actorId)
        }, true);
        sendToPeer(peer, { type: "sync:request" }, true);

        const queued = peer.pendingMessages.splice(0);
        for(const message of queued) sendToPeer(peer, message, true);

        updatePresence();
        showToast(`${peer.name} connected peer-to-peer`);
    };

    channel.onmessage = (event) => handlePeerMessage(peer, event.data);
    channel.onclose = updatePresence;
    channel.onerror = () => updatePresence();
}

function sendToPeer(peer, message, important) {
    if(!peer || !message) return false;

    if(!peer.channel || peer.channel.readyState !== "open") {
        if(important && peer.pendingMessages.length < 200) {
            peer.pendingMessages.push(message);
        }
        return false;
    }

    if(!important && peer.channel.bufferedAmount > 262144) return false;

    try {
        peer.channel.send(JSON.stringify(message));
        return true;
    }
    catch(error) {
        return false;
    }
}

function broadcastMessage(message, important = false, exceptPeerId = null) {
    for(const peer of peers.values()) {
        if(peer.id === exceptPeerId) continue;
        sendToPeer(peer, message, important);
    }
}

function sendState(peer) {
    const allOperations = Array.from(operationLog.values());
    const chunkSize = 35;
    const total = Math.max(1, Math.ceil(allOperations.length / chunkSize));
    const syncId = makeId();

    if(allOperations.length === 0) {
        sendToPeer(peer, { type: "sync:chunk", syncId, index: 0, total: 1, operations: [] }, true);
        return;
    }

    for(let index = 0; index < total; index++) {
        sendToPeer(peer, {
            type: "sync:chunk",
            syncId,
            index,
            total,
            operations: allOperations.slice(index * chunkSize, (index + 1) * chunkSize)
        }, true);
    }
}

function handlePeerMessage(peer, raw) {
    if(typeof raw !== "string" || raw.length > 750000) return;

    let message;
    try {
        message = JSON.parse(raw);
    }
    catch(error) {
        return;
    }

    if(!message || typeof message.type !== "string") return;

    if(message.type === "hello") {
        peer.actorId = String(message.actorId || "").slice(0, 80);
        peer.name = cleanName(message.name || peer.name);
        updatePresence();
    }
    else if(message.type === "sync:request") {
        sendState(peer);
    }
    else if(message.type === "sync:chunk") {
        const accepted = mergeOperations(message.operations || []);
        for(const op of accepted) {
            broadcastMessage({ type: "op", operation: op }, true, peer.id);
        }
        if(message.index === message.total - 1 && accepted.length > 0) {
            showToast("Shared board synchronized");
        }
    }
    else if(message.type === "op") {
        const accepted = mergeOperations([message.operation]);
        if(accepted.length > 0) {
            const op = accepted[0];
            if(op.kind === "stroke:add") {
                previews.delete(op.payload.stroke.id);
            }
            scheduleRender();
            broadcastMessage({ type: "op", operation: op }, true, peer.id);
        }
    }
    else if(message.type === "preview:start") {
        const stroke = sanitizeStroke(message.stroke);
        if(stroke) {
            stroke.previewUpdatedAt = Date.now();
            previews.set(stroke.id, stroke);
            scheduleRender();
        }
    }
    else if(message.type === "preview:points") {
        const id = String(message.strokeId || "").slice(0, 140);
        const stroke = previews.get(id);
        if(!stroke) return;

        const points = sanitizePoints(message.points, 800);
        stroke.points.push(...points);
        if(stroke.points.length > 12000) {
            stroke.points.splice(0, stroke.points.length - 12000);
        }
        stroke.previewUpdatedAt = Date.now();
        scheduleRender();
    }
    else if(message.type === "preview:end") {
        previews.delete(String(message.strokeId || ""));
        scheduleRender();
    }
    else if(message.type === "cursor") {
        updateRemoteCursor(peer, message);
    }
}

function sanitizePoint(point) {
    if(!point || !Number.isFinite(Number(point.x)) || !Number.isFinite(Number(point.y))) return null;
    return {
        x: Math.min(1, Math.max(0, Number(point.x))),
        y: Math.min(1, Math.max(0, Number(point.y)))
    };
}

function sanitizePoints(points, limit = 12000) {
    if(!Array.isArray(points)) return [];
    const result = [];
    for(const point of points.slice(0, limit)) {
        const clean = sanitizePoint(point);
        if(clean) result.push(clean);
    }
    return result;
}

function sanitizeStroke(value) {
    if(!value || typeof value.id !== "string") return null;
    const points = sanitizePoints(value.points);
    if(points.length === 0) return null;

    const color = /^#[0-9a-fA-F]{6}$/.test(String(value.color || ""))
        ? String(value.color)
        : "#1b2333";

    return {
        id: value.id.slice(0, 140),
        actorId: String(value.actorId || "peer").slice(0, 80),
        tool: value.tool === "eraser" ? "eraser" : "pencil",
        color,
        size: Math.min(0.12, Math.max(0.001, Number(value.size) || 0.006)),
        points
    };
}

function sanitizeOperation(value) {
    if(!value || typeof value.opId !== "string" || !allowedOperations.has(value.kind)) return null;

    const clock = Number(value.lamport);
    if(!Number.isSafeInteger(clock) || clock < 1 || clock > 1000000000000) return null;

    const op = {
        opId: value.opId.slice(0, 180),
        actorId: String(value.actorId || "peer").slice(0, 80),
        lamport: clock,
        kind: value.kind,
        payload: {},
        createdAt: Number(value.createdAt) || Date.now()
    };

    if(op.kind === "stroke:add") {
        const stroke = sanitizeStroke(value.payload && value.payload.stroke);
        if(!stroke) return null;
        op.payload.stroke = stroke;
    }

    return op;
}

function mergeOperations(values) {
    const accepted = [];
    for(const value of values) {
        const op = sanitizeOperation(value);
        if(!op || operationLog.has(op.opId)) continue;

        operationLog.set(op.opId, op);
        lamport = Math.max(lamport, op.lamport);
        accepted.push(op);
    }

    if(accepted.length > 0) recomputeBoard();
    return accepted;
}

function createOperation(kind, payload = {}) {
    lamport++;
    return {
        opId: `${actorId}:${lamport}:${makeId()}`,
        actorId,
        lamport,
        kind,
        payload,
        createdAt: Date.now()
    };
}

function commitOperation(kind, payload = {}) {
    const value = createOperation(kind, payload);
    const accepted = mergeOperations([value]);
    if(accepted.length === 0) return;
    broadcastMessage({ type: "op", operation: accepted[0] }, true);
}

function recomputeBoard() {
    board = BoardState.materialize(operationLog.values());
    undoButton.disabled = !board.canUndo;
    redoButton.disabled = !board.canRedo;
    clearButton.disabled = board.visibleCount === 0;
    scheduleRender();
}

function resizeCanvas() {
    const rect = canvas.getBoundingClientRect();
    canvasWidth = Math.max(1, rect.width);
    canvasHeight = Math.max(1, rect.height);
    pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(canvasWidth * pixelRatio);
    canvas.height = Math.round(canvasHeight * pixelRatio);
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    scheduleRender();
}

function scheduleRender() {
    if(renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
        renderQueued = false;
        renderBoard();
    });
}

function renderBoard() {
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    ctx.clearRect(0, 0, canvasWidth, canvasHeight);

    for(const stroke of board.orderedStrokes) {
        drawStroke(ctx, stroke, canvasWidth, canvasHeight);
    }

    for(const stroke of previews.values()) {
        drawStroke(ctx, stroke, canvasWidth, canvasHeight);
    }

    ctx.globalCompositeOperation = "source-over";
}

function drawStroke(target, stroke, width, height) {
    if(!stroke || !Array.isArray(stroke.points) || stroke.points.length === 0) return;

    const size = Math.max(1, stroke.size * Math.min(width, height));
    target.save();
    target.globalCompositeOperation = stroke.tool === "eraser" ? "destination-out" : "source-over";
    target.strokeStyle = stroke.color;
    target.fillStyle = stroke.color;
    target.lineWidth = size;
    target.lineCap = "round";
    target.lineJoin = "round";

    const first = stroke.points[0];
    if(stroke.points.length === 1) {
        target.beginPath();
        target.arc(first.x * width, first.y * height, size / 2, 0, Math.PI * 2);
        target.fill();
        target.restore();
        return;
    }

    target.beginPath();
    target.moveTo(first.x * width, first.y * height);
    for(let i = 1; i < stroke.points.length; i++) {
        const point = stroke.points[i];
        target.lineTo(point.x * width, point.y * height);
    }
    target.stroke();
    target.restore();
}

function canvasPoint(event) {
    const rect = canvas.getBoundingClientRect();
    return {
        x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
        y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
    };
}

function pointDistance(a, b) {
    const x = a.x - b.x;
    const y = a.y - b.y;
    return Math.sqrt(x * x + y * y);
}

function startStroke(event) {
    if(!joined || event.button !== 0) return;
    event.preventDefault();

    const point = canvasPoint(event);
    activePointerId = event.pointerId;
    activeStroke = {
        id: `${actorId}:${makeId()}`,
        actorId,
        tool: activeTool,
        color: activeColor,
        size: Number(widthInput.value) / Math.max(1, Math.min(canvasWidth, canvasHeight)),
        points: [point]
    };

    previews.set(activeStroke.id, activeStroke);
    canvas.setPointerCapture(event.pointerId);
    broadcastMessage({ type: "preview:start", stroke: activeStroke });
    scheduleRender();
}

function moveStroke(event) {
    const point = canvasPoint(event);
    queueCursor(point, true);

    if(!activeStroke || event.pointerId !== activePointerId) return;
    event.preventDefault();

    const events = typeof event.getCoalescedEvents === "function"
        ? event.getCoalescedEvents()
        : [event];
    const freshPoints = [];

    for(const item of events) {
        const next = canvasPoint(item);
        const previous = activeStroke.points[activeStroke.points.length - 1];
        if(pointDistance(previous, next) >= 0.0007) {
            activeStroke.points.push(next);
            freshPoints.push(next);
        }
    }

    if(freshPoints.length > 0) {
        broadcastMessage({
            type: "preview:points",
            strokeId: activeStroke.id,
            points: freshPoints
        });
        scheduleRender();
    }
}

function finishStroke(event, shouldCommit = true) {
    if(!activeStroke || event.pointerId !== activePointerId) return;
    event.preventDefault();

    try {
        if(canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    }
    catch(error) {
        // Pointer capture may already be released by the browser.
    }

    const stroke = activeStroke;
    activeStroke = null;
    activePointerId = null;
    previews.delete(stroke.id);

    if(shouldCommit) {
        commitOperation("stroke:add", { stroke });
    }

    broadcastMessage({ type: "preview:end", strokeId: stroke.id });
    scheduleRender();
}

function queueCursor(point, active) {
    pendingCursor = { point, active };
    if(cursorQueued) return;

    cursorQueued = true;
    requestAnimationFrame(() => {
        cursorQueued = false;
        if(!pendingCursor) return;

        broadcastMessage({
            type: "cursor",
            actorId,
            name: displayName,
            color: colorFor(actorId),
            point: pendingCursor.point,
            active: pendingCursor.active
        });
        pendingCursor = null;
    });
}

function updateRemoteCursor(peer, message) {
    const point = sanitizePoint(message.point);
    const key = String(message.actorId || peer.actorId || peer.id).slice(0, 80);
    if(!key) return;

    let item = cursorElements.get(key);
    if(!item) {
        const element = document.createElement("div");
        element.className = "remote-cursor";
        const label = document.createElement("span");
        element.appendChild(label);
        remoteCursorLayer.appendChild(element);
        item = { element, label, timer: null };
        cursorElements.set(key, item);
    }

    if(message.active === false || !point) {
        item.element.style.opacity = "0";
        return;
    }

    item.label.textContent = cleanName(message.name || peer.name);
    item.element.style.setProperty("--cursor", /^#[0-9a-fA-F]{6}$/.test(message.color || "") ? message.color : colorFor(key));
    item.element.style.left = `${point.x * canvasWidth}px`;
    item.element.style.top = `${point.y * canvasHeight}px`;
    item.element.style.opacity = "1";

    clearTimeout(item.timer);
    item.timer = setTimeout(() => {
        item.element.style.opacity = "0";
    }, 2200);
}

function removePeer(peerId) {
    const peer = peers.get(peerId);
    if(!peer) return;

    clearTimeout(peer.disconnectTimer);
    try { if(peer.channel) peer.channel.close(); } catch(error) { /* already closed */ }
    try { peer.pc.close(); } catch(error) { /* already closed */ }

    if(peer.actorId && cursorElements.has(peer.actorId)) {
        const cursor = cursorElements.get(peer.actorId);
        cursor.element.remove();
        cursorElements.delete(peer.actorId);
    }

    peers.delete(peerId);
    updatePresence();
}

function closeAllPeers() {
    for(const id of Array.from(peers.keys())) removePeer(id);
}

function setTool(tool) {
    activeTool = tool === "eraser" ? "eraser" : "pencil";
    canvas.style.cursor = activeTool === "eraser" ? "cell" : "crosshair";

    for(const button of toolButtons) {
        const selected = button.dataset.tool === activeTool;
        button.classList.toggle("active", selected);
        button.setAttribute("aria-pressed", String(selected));
    }
}

function setColor(color, sourceButton = null) {
    if(!/^#[0-9a-fA-F]{6}$/.test(color)) return;
    activeColor = color;
    setTool("pencil");

    for(const button of colorButtons) {
        button.classList.toggle("selected", button === sourceButton);
    }
    customColorLabel.classList.toggle("selected", sourceButton === null);
}

function updateWidthPreview() {
    const scale = 0.55 + (Number(widthInput.value) / 28) * 1.5;
    widthPreview.style.setProperty("--preview-scale", scale.toFixed(2));
}

function downloadBoard() {
    const output = document.createElement("canvas");
    const scale = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    output.width = Math.round(canvasWidth * scale);
    output.height = Math.round(canvasHeight * scale);
    const out = output.getContext("2d");
    out.scale(scale, scale);

    for(const stroke of board.orderedStrokes) {
        drawStroke(out, stroke, canvasWidth, canvasHeight);
    }

    out.save();
    out.globalCompositeOperation = "destination-over";
    out.fillStyle = "#fbfaf6";
    out.fillRect(0, 0, canvasWidth, canvasHeight);
    out.restore();

    const link = document.createElement("a");
    link.download = `canvasroom-${roomId || "board"}.png`;
    link.href = output.toDataURL("image/png");
    link.click();
}

async function copyRoomLink() {
    if(!roomId) return;
    const url = new URL(window.location.href);
    url.searchParams.set("room", roomId);

    try {
        await navigator.clipboard.writeText(url.toString());
        showToast("Room link copied");
    }
    catch(error) {
        const input = document.createElement("input");
        input.value = url.toString();
        document.body.appendChild(input);
        input.select();
        document.execCommand("copy");
        input.remove();
        showToast("Room link copied");
    }
}

socket.on("connect", () => {
    updatePresence();
    if(joined) rejoinAfterReconnect();
});

socket.on("disconnect", () => {
    closeAllPeers();
    updatePresence();
});

socket.on("signal", handleSignal);

socket.on("peer:joined", (peer) => {
    ensurePeer(peer);
    showToast(`${cleanName(peer.name)} joined the room`);
});

socket.on("peer:left", (peer) => {
    const previous = peers.get(peer.id);
    if(previous) showToast(`${previous.name} left the room`);
    removePeer(peer.id);
});

joinForm.addEventListener("submit", (event) => {
    event.preventDefault();
    joinWorkspace();
});

newRoomButton.addEventListener("click", () => {
    roomInput.value = makeRoomCode();
});

roomInput.addEventListener("input", () => {
    const cleaned = cleanRoom(roomInput.value);
    if(roomInput.value !== cleaned) roomInput.value = cleaned;
});

copyLinkButton.addEventListener("click", copyRoomLink);

for(const button of toolButtons) {
    button.addEventListener("click", () => setTool(button.dataset.tool));
}

for(const button of colorButtons) {
    button.addEventListener("click", () => setColor(button.dataset.color, button));
}

customColor.addEventListener("input", () => setColor(customColor.value));
widthInput.addEventListener("input", updateWidthPreview);

undoButton.addEventListener("click", () => {
    if(board.canUndo) commitOperation("history:undo");
});

redoButton.addEventListener("click", () => {
    if(board.canRedo) commitOperation("history:redo");
});

clearButton.addEventListener("click", () => {
    if(board.visibleCount === 0) return;
    commitOperation("board:clear");
    showToast("Board cleared — undo is available");
});

downloadButton.addEventListener("click", downloadBoard);

canvas.addEventListener("pointerdown", startStroke);
canvas.addEventListener("pointermove", moveStroke);
canvas.addEventListener("pointerup", (event) => finishStroke(event, true));
canvas.addEventListener("pointercancel", (event) => finishStroke(event, false));
canvas.addEventListener("pointerleave", () => {
    if(!activeStroke) queueCursor({ x: 0, y: 0 }, false);
});
canvas.addEventListener("contextmenu", (event) => event.preventDefault());

window.addEventListener("resize", resizeCanvas);
window.addEventListener("beforeunload", () => {
    if(joined) socket.emit("room:leave");
});

window.addEventListener("keydown", (event) => {
    const target = event.target;
    const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
    if(typing) return;

    const modifier = event.ctrlKey || event.metaKey;
    if(modifier && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if(event.shiftKey) {
            if(board.canRedo) commitOperation("history:redo");
        }
        else if(board.canUndo) {
            commitOperation("history:undo");
        }
    }
    else if(modifier && event.key.toLowerCase() === "y") {
        event.preventDefault();
        if(board.canRedo) commitOperation("history:redo");
    }
    else if(event.key.toLowerCase() === "p") {
        setTool("pencil");
    }
    else if(event.key.toLowerCase() === "e") {
        setTool("eraser");
    }
});

setInterval(() => {
    const now = Date.now();
    let changed = false;
    for(const [id, stroke] of previews.entries()) {
        if(stroke !== activeStroke && now - Number(stroke.previewUpdatedAt || now) > 7000) {
            previews.delete(id);
            changed = true;
        }
    }
    if(changed) scheduleRender();
}, 3000);

const params = new URLSearchParams(window.location.search);
roomInput.value = cleanRoom(params.get("room")) || makeRoomCode();
displayNameInput.value = localStorage.getItem("canvasroom-name") || "";
resizeCanvas();
updateWidthPreview();
updatePresence();
displayNameInput.focus();
