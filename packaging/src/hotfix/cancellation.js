/** Mini-game shells may have neither DOM events nor a global AbortController.
 * Keep the minimal cancellation surface local to the verified download pipeline. */
export function createController() {
    if (typeof AbortController === 'function') {
        const controller = new AbortController();
        const signal = controller.signal;
        if (typeof signal.throwIfAborted !== 'function') {
            Object.defineProperty(signal, 'throwIfAborted', { value() {
                    if (signal.aborted)
                        throw signal.reason ?? abortError();
                } });
        }
        return controller;
    }
    const listeners = new Set();
    let aborted = false, reason;
    const signal = {
        get aborted() { return aborted; },
        get reason() { return reason; },
        onabort: null,
        addEventListener(type, listener) {
            if (!aborted && type === 'abort' && listener)
                listeners.add(listener);
        },
        removeEventListener(type, listener) {
            if (type === 'abort' && listener)
                listeners.delete(listener);
        },
        throwIfAborted() { if (aborted)
            throw reason; },
    };
    return {
        signal,
        abort(cause) {
            if (aborted)
                return;
            aborted = true;
            reason = cause === undefined ? abortError() : cause;
            const event = { type: 'abort', target: signal, currentTarget: signal };
            for (const listener of listeners) {
                if (typeof listener === 'function')
                    listener.call(signal, event);
                else
                    listener.handleEvent(event);
            }
            listeners.clear();
            signal.onabort?.call(signal, event);
        },
    };
}
function abortError() {
    const error = new Error('Operation aborted');
    error.name = 'AbortError';
    return error;
}
