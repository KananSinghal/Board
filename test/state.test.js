const test = require("node:test");
const assert = require("node:assert/strict");
const { materialize } = require("../public/state.js");

function stroke(id, actorId, lamport) {
    return {
        opId: `${actorId}-${lamport}`,
        actorId,
        lamport,
        kind: "stroke:add",
        payload: {
            stroke: {
                id,
                actorId,
                tool: "pencil",
                color: "#111111",
                size: 0.01,
                points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }]
            }
        }
    };
}

function op(kind, actorId, lamport) {
    return {
        opId: `${actorId}-${lamport}-${kind}`,
        actorId,
        lamport,
        kind,
        payload: {}
    };
}

test("operations converge even when received in different orders", () => {
    const operations = [
        stroke("a", "peer-a", 1),
        stroke("b", "peer-b", 1),
        op("history:undo", "peer-a", 2)
    ];

    const first = materialize(operations);
    const second = materialize([operations[2], operations[0], operations[1]]);

    assert.deepEqual(first.orderedStrokes, second.orderedStrokes);
    assert.equal(first.orderedStrokes.length, 1);
    assert.equal(first.orderedStrokes[0].id, "a");
});

test("shared undo and redo affect the same global action", () => {
    const operations = [
        stroke("a", "peer-a", 1),
        stroke("b", "peer-a", 2),
        op("history:undo", "peer-b", 3),
        op("history:redo", "peer-a", 4)
    ];

    const board = materialize(operations);
    assert.deepEqual(board.orderedStrokes.map((item) => item.id), ["a", "b"]);
    assert.equal(board.canRedo, false);
});

test("clear is recoverable through the shared undo log", () => {
    const operations = [
        stroke("a", "peer-a", 1),
        stroke("b", "peer-b", 2),
        op("board:clear", "peer-a", 3),
        op("history:undo", "peer-b", 4)
    ];

    const board = materialize(operations);
    assert.deepEqual(board.orderedStrokes.map((item) => item.id), ["a", "b"]);
});

test("a new drawing invalidates the redo branch", () => {
    const operations = [
        stroke("a", "peer-a", 1),
        op("history:undo", "peer-a", 2),
        stroke("b", "peer-b", 3),
        op("history:redo", "peer-a", 4)
    ];

    const board = materialize(operations);
    assert.deepEqual(board.orderedStrokes.map((item) => item.id), ["b"]);
});
