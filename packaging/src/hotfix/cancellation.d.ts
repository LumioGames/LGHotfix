/** Mini-game shells may have neither DOM events nor a global AbortController.
 * Keep the minimal cancellation surface local to the verified download pipeline. */
export declare function createController(): AbortController;
