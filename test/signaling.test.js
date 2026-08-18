const test = require("node:test");
const assert = require("node:assert/strict");
const { io: createClient } = require("socket.io-client");
const { createWorkspaceServer } = require("../server.js");

function connect(url) {
    return new Promise((resolve, reject) => {
        const client = createClient(url, {
            transports: ["websocket"],
            forceNew: true,
            reconnection: false
        });
        client.once("connect", () => resolve(client));
        client.once("connect_error", reject);
    });
}

function join(client, roomId, name) {
    return new Promise((resolve) => {
        client.emit("room:join", { roomId, name }, resolve);
    });
}

function once(client, event) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), 1500);
        client.once(event, (value) => {
            clearTimeout(timer);
            resolve(value);
        });
    });
}

test("the signaling server discovers peers and isolates rooms", async (t) => {
    const workspace = createWorkspaceServer();
    const port = await workspace.start(0, "127.0.0.1");
    const url = `http://127.0.0.1:${port}`;
    const clients = [];

    t.after(async () => {
        for(const client of clients) client.disconnect();
        await workspace.close();
    });

    const first = await connect(url);
    clients.push(first);
    const firstJoin = await join(first, "DEMO-ROOM", "Kanan");
    assert.equal(firstJoin.ok, true);
    assert.equal(firstJoin.peers.length, 0);

    const joinedNotice = once(first, "peer:joined");
    const second = await connect(url);
    clients.push(second);
    const secondJoin = await join(second, "DEMO-ROOM", "Interviewer");
    assert.equal(secondJoin.peers.length, 1);
    assert.equal(secondJoin.peers[0].id, first.id);
    assert.equal((await joinedNotice).name, "Interviewer");

    const relayedSignal = once(first, "signal");
    second.emit("signal", {
        target: first.id,
        description: { type: "offer", sdp: "test-sdp" }
    });
    const signal = await relayedSignal;
    assert.equal(signal.from, second.id);
    assert.equal(signal.name, "Interviewer");
    assert.equal(signal.description.type, "offer");

    const third = await connect(url);
    clients.push(third);
    await join(third, "OTHER-ROOM", "Outside peer");
    let leaked = false;
    first.once("signal", () => { leaked = true; });
    third.emit("signal", {
        target: first.id,
        description: { type: "offer", sdp: "must-not-leak" }
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(leaked, false);

    const leftNotice = once(first, "peer:left");
    const secondId = second.id;
    second.disconnect();
    assert.equal((await leftNotice).id, secondId);
});
