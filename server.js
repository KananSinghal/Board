const path = require("path");
const http = require("http");
const express = require("express");
const { Server } = require("socket.io");

function cleanRoom(value) {
    return String(value || "")
        .toUpperCase()
        .replace(/[^A-Z0-9-]/g, "")
        .slice(0, 24);
}

function cleanName(value) {
    const name = String(value || "Guest")
        .replace(/[<>]/g, "")
        .trim()
        .slice(0, 32);
    return name || "Guest";
}

function createWorkspaceServer() {
    const app = express();
    const server = http.createServer(app);
    const io = new Server(server, {
        maxHttpBufferSize: 1e6,
        pingTimeout: 20000,
        pingInterval: 25000
    });

    app.disable("x-powered-by");
    app.get("/health", (req, res) => {
        res.status(200).json({ ok: true, service: "webrtc-collaborative-workspace" });
    });
    app.use(express.static(path.join(__dirname, "public")));

    function peerInfo(socket) {
        return {
            id: socket.id,
            name: socket.data.name || "Guest"
        };
    }

    function leaveCurrentRoom(socket) {
        const roomId = socket.data.roomId;
        if(!roomId) return;

        socket.to(roomId).emit("peer:left", { id: socket.id });
        socket.leave(roomId);
        socket.data.roomId = null;
    }

    io.on("connection", (socket) => {
        socket.on("room:join", (payload, done) => {
            const roomId = cleanRoom(payload && payload.roomId);
            const name = cleanName(payload && payload.name);

            if(roomId.length < 4) {
                if(typeof done === "function") {
                    done({ ok: false, error: "Room code must contain at least 4 characters." });
                }
                return;
            }

            leaveCurrentRoom(socket);

            const memberIds = Array.from(io.sockets.adapter.rooms.get(roomId) || []);
            const peers = memberIds
                .map((id) => io.sockets.sockets.get(id))
                .filter(Boolean)
                .map(peerInfo);

            socket.data.roomId = roomId;
            socket.data.name = name;
            socket.join(roomId);

            if(typeof done === "function") {
                done({ ok: true, roomId, peers });
            }

            socket.to(roomId).emit("peer:joined", peerInfo(socket));
        });

        socket.on("signal", (payload) => {
            const roomId = socket.data.roomId;
            const targetId = payload && payload.target;
            if(!roomId || !targetId) return;

            const target = io.sockets.sockets.get(targetId);
            if(!target || target.data.roomId !== roomId) return;

            target.emit("signal", {
                from: socket.id,
                name: socket.data.name || "Guest",
                description: payload.description || null,
                candidate: payload.candidate || null
            });
        });

        socket.on("room:leave", () => {
            leaveCurrentRoom(socket);
        });

        socket.on("disconnecting", () => {
            const roomId = socket.data.roomId;
            if(roomId) {
                socket.to(roomId).emit("peer:left", { id: socket.id });
            }
        });
    });

    function start(port = 3000, host = "0.0.0.0") {
        return new Promise((resolve, reject) => {
            server.once("error", reject);
            server.listen(port, host, () => {
                server.off("error", reject);
                resolve(server.address().port);
            });
        });
    }

    function close() {
        return new Promise((resolve) => io.close(resolve));
    }

    return { app, server, io, start, close };
}

if(require.main === module) {
    const workspace = createWorkspaceServer();
    const port = Number(process.env.PORT) || 3000;
    workspace.start(port).then((actualPort) => {
        console.log(`Collaborative workspace running on port ${actualPort}`);
    });
}

module.exports = { createWorkspaceServer };
