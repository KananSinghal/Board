(function(root, factory) {
    const api = factory();
    if(typeof module === "object" && module.exports) {
        module.exports = api;
    }
    root.BoardState = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
    function compareOps(a, b) {
        const clockA = Number(a.lamport) || 0;
        const clockB = Number(b.lamport) || 0;

        if(clockA !== clockB) return clockA - clockB;

        const actorCompare = String(a.actorId || "").localeCompare(String(b.actorId || ""));
        if(actorCompare !== 0) return actorCompare;

        return String(a.opId || "").localeCompare(String(b.opId || ""));
    }

    function validStroke(stroke) {
        return Boolean(
            stroke &&
            typeof stroke.id === "string" &&
            Array.isArray(stroke.points) &&
            stroke.points.length > 0
        );
    }

    function applyAction(action, visible, forward) {
        if(!action) return;

        if(action.kind === "add") {
            for(const id of action.ids) {
                if(forward) visible.add(id);
                else visible.delete(id);
            }
        }

        if(action.kind === "clear") {
            for(const id of action.ids) {
                if(forward) visible.delete(id);
                else visible.add(id);
            }
        }
    }

    function materialize(operations) {
        const sorted = Array.from(operations || []).sort(compareOps);
        const strokes = new Map();
        const visible = new Set();
        const drawOrder = [];
        const history = [];
        const redo = [];

        for(const op of sorted) {
            if(!op || typeof op.kind !== "string") continue;

            if(op.kind === "stroke:add") {
                const stroke = op.payload && op.payload.stroke;
                if(!validStroke(stroke) || strokes.has(stroke.id)) continue;

                strokes.set(stroke.id, stroke);
                drawOrder.push(stroke.id);
                visible.add(stroke.id);
                history.push({ kind: "add", ids: [stroke.id] });
                redo.length = 0;
            }
            else if(op.kind === "board:clear") {
                const ids = drawOrder.filter((id) => visible.has(id));
                if(ids.length === 0) continue;

                const action = { kind: "clear", ids };
                applyAction(action, visible, true);
                history.push(action);
                redo.length = 0;
            }
            else if(op.kind === "history:undo") {
                const action = history.pop();
                if(!action) continue;

                applyAction(action, visible, false);
                redo.push(action);
            }
            else if(op.kind === "history:redo") {
                const action = redo.pop();
                if(!action) continue;

                applyAction(action, visible, true);
                history.push(action);
            }
        }

        const orderedStrokes = drawOrder
            .filter((id) => visible.has(id))
            .map((id) => strokes.get(id));

        return {
            orderedStrokes,
            canUndo: history.length > 0,
            canRedo: redo.length > 0,
            visibleCount: visible.size,
            operationCount: sorted.length
        };
    }

    return { compareOps, materialize };
});
