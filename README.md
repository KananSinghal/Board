# WebRTC Collaborative Workspace

A real-time shared whiteboard built with HTML5 Canvas, WebRTC RTCDataChannels, Socket.IO signaling, Node.js, and Express.

## What the application genuinely does

- Socket.IO creates rooms and relays WebRTC offers, answers, and ICE candidates.
- Canvas strokes, cursors, operation events, and state snapshots travel peer-to-peer through WebRTC data channels.
- Every browser stores the same deterministic operation log. Lamport ordering makes concurrent operations converge to one board state.
- Undo, redo, and clear are shared operations rather than separate local image histories.
- A participant who joins late requests and merges the current operation log from connected peers.
- Pointer Events support mouse, touch, and stylus input.

## Run locally

```bash
npm install
npm start
```

Open `http://localhost:3000`, create a room, copy its link, and open that link in a second browser or incognito window.

## Deploy to Render

1. Push this folder to a GitHub repository.
2. In Render, choose **New > Blueprint** and select the repository.
3. Render reads `render.yaml`; approve the `webrtc-collaborative-workspace` web service.
4. After deployment, open the Render URL in two browsers and join the same room.

You can also create a normal Render Web Service with:

- Build command: `npm ci`
- Start command: `npm start`
- Health check: `/health`

No environment variables are required.

## Architecture

```text
Browser A -- Socket.IO signaling --> Node/Render <-- Socket.IO signaling -- Browser B
Browser A <=============== WebRTC RTCDataChannel ========================> Browser B
```

The Render service does not receive drawing payloads. It only helps peers discover one another and negotiate their WebRTC connection.

## Demo checklist

1. Open the same room link in two browser windows.
2. Wait until both windows show `1 peer connected`.
3. Draw from each side and show the remote cursor and live stroke.
4. Undo in either browser; both canvases update identically.
5. Draw again, refresh or join from a third window, and show late-join synchronization.

## Practical limitation

The included public STUN servers are enough for local demos and many normal networks. A production application should add a TURN service for users behind restrictive corporate or carrier-grade NAT networks. Board state is distributed among active peers; when the last peer leaves, the room state disappears.
