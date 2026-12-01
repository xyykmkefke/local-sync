import { LoroDoc, EphemeralStoreWasm, UndoManager, isValidContainerId, AwarenessWasm, callPendingEvents } from "./loro_wasm.js";
export * from "./loro_wasm.js";

/**
 * @deprecated Please use LoroDoc
 */
class Loro extends LoroDoc {
}
const CONTAINER_TYPES = [
    "Map",
    "Text",
    "List",
    "Tree",
    "MovableList",
    "Counter",
];
function isContainerId(s) {
    return isValidContainerId(s);
}
/**  Whether the value is a container.
 *
 * # Example
 *
 * ```ts
 * const doc = new LoroDoc();
 * const map = doc.getMap("map");
 * const list = doc.getList("list");
 * const text = doc.getText("text");
 * isContainer(map); // true
 * isContainer(list); // true
 * isContainer(text); // true
 * isContainer(123); // false
 * isContainer("123"); // false
 * isContainer({}); // false
 * ```
 */
function isContainer(value) {
    if (typeof value !== "object" || value == null) {
        return false;
    }
    const p = Object.getPrototypeOf(value);
    if (p == null || typeof p !== "object" || typeof p["kind"] !== "function") {
        return false;
    }
    return CONTAINER_TYPES.includes(value.kind());
}
/**  Get the type of a value that may be a container.
 *
 * # Example
 *
 * ```ts
 * const doc = new LoroDoc();
 * const map = doc.getMap("map");
 * const list = doc.getList("list");
 * const text = doc.getText("text");
 * getType(map); // "Map"
 * getType(list); // "List"
 * getType(text); // "Text"
 * getType(123); // "Json"
 * getType("123"); // "Json"
 * getType({}); // "Json"
 * ```
 */
function getType(value) {
    if (isContainer(value)) {
        return value.kind();
    }
    return "Json";
}
function newContainerID(id, type) {
    return `cid:${id.counter}@${id.peer}:${type}`;
}
function newRootContainerID(name, type) {
    return `cid:root-${name}:${type}`;
}
/**
 * @deprecated Please use `EphemeralStore` instead.
 *
 * Awareness is a structure that allows to track the ephemeral state of the peers.
 *
 * If we don't receive a state update from a peer within the timeout, we will remove their state.
 * The timeout is in milliseconds. This can be used to handle the offline state of a peer.
 */
class Awareness {
    constructor(peer, timeout = 30000) {
        this.listeners = new Set();
        this.inner = new AwarenessWasm(peer, timeout);
        this.peer = peer;
        this.timeout = timeout;
    }
    apply(bytes, origin = "remote") {
        const { updated, added } = this.inner.apply(bytes);
        this.listeners.forEach((listener) => {
            listener({ updated, added, removed: [] }, origin);
        });
        this.startTimerIfNotEmpty();
    }
    setLocalState(state) {
        const wasEmpty = this.inner.getState(this.peer) == null;
        this.inner.setLocalState(state);
        if (wasEmpty) {
            this.listeners.forEach((listener) => {
                listener({ updated: [], added: [this.inner.peer()], removed: [] }, "local");
            });
        }
        else {
            this.listeners.forEach((listener) => {
                listener({ updated: [this.inner.peer()], added: [], removed: [] }, "local");
            });
        }
        this.startTimerIfNotEmpty();
    }
    getLocalState() {
        return this.inner.getState(this.peer);
    }
    getAllStates() {
        return this.inner.getAllStates();
    }
    encode(peers) {
        return this.inner.encode(peers);
    }
    encodeAll() {
        return this.inner.encodeAll();
    }
    addListener(listener) {
        this.listeners.add(listener);
    }
    removeListener(listener) {
        this.listeners.delete(listener);
    }
    peers() {
        return this.inner.peers();
    }
    destroy() {
        clearInterval(this.timer);
        this.listeners.clear();
    }
    startTimerIfNotEmpty() {
        if (this.inner.isEmpty() || this.timer != null) {
            return;
        }
        this.timer = setInterval(() => {
            const removed = this.inner.removeOutdated();
            if (removed.length > 0) {
                this.listeners.forEach((listener) => {
                    listener({ updated: [], added: [], removed }, "timeout");
                });
            }
            if (this.inner.isEmpty()) {
                clearInterval(this.timer);
                this.timer = undefined;
            }
        }, this.timeout / 2);
    }
}
/**
 * EphemeralStore tracks ephemeral key-value state across peers.
 *
 * - Use it for lightweight presence/state like cursors, selections, and UI hints.
 * - Conflict resolution is timestamp-based LWW (Last-Write-Wins) per key.
 * - Timeout unit: milliseconds.
 * - After timeout: keys are considered expired. They are omitted from
 *   `encode(key)`, `encodeAll()` and `getAllStates()`. A periodic cleanup runs
 *   while the store is non-empty and removes expired keys; when removals happen
 *   subscribers receive an event with `by: "timeout"` and the `removed` keys.
 *
 * See: https://loro.dev/docs/tutorial/ephemeral
 *
 * @param timeout Inactivity timeout in milliseconds (default: 30000). If a key
 * doesn't receive updates within this duration, it will expire and be removed
 * on the next cleanup tick.
 *
 * @example
 * ```ts
 * const store = new EphemeralStore();
 * const store2 = new EphemeralStore();
 * // Subscribe to local updates and forward over the wire
 * store.subscribeLocalUpdates((data) => {
 *   store2.apply(data);
 * });
 * // Subscribe to all updates (including removals by timeout)
 * store2.subscribe((event) => {
 *   console.log("event:", event);
 * });
 * // Set a value
 * store.set("key", "value");
 * // Encode the value
 * const encoded = store.encode("key");
 * // Apply the encoded value
 * store2.apply(encoded);
 * ```
 */
class EphemeralStore {
    constructor(timeout = 30000) {
        this.inner = new EphemeralStoreWasm(timeout);
        this.timeout = timeout;
    }
    apply(bytes) {
        this.inner.apply(bytes);
        this.startTimerIfNotEmpty();
    }
    set(key, value) {
        this.inner.set(key, value);
        this.startTimerIfNotEmpty();
    }
    delete(key) {
        this.inner.delete(key);
    }
    get(key) {
        return this.inner.get(key);
    }
    getAllStates() {
        return this.inner.getAllStates();
    }
    encode(key) {
        return this.inner.encode(key);
    }
    encodeAll() {
        return this.inner.encodeAll();
    }
    keys() {
        return this.inner.keys();
    }
    destroy() {
        clearInterval(this.timer);
    }
    subscribe(listener) {
        return this.inner.subscribe(listener);
    }
    subscribeLocalUpdates(listener) {
        return this.inner.subscribeLocalUpdates(listener);
    }
    startTimerIfNotEmpty() {
        if (this.inner.isEmpty() || this.timer != null) {
            return;
        }
        this.timer = setInterval(() => {
            this.inner.removeOutdated();
            if (this.inner.isEmpty()) {
                clearInterval(this.timer);
                this.timer = undefined;
            }
        }, this.timeout / 2);
    }
}
LoroDoc.prototype.toJsonWithReplacer = function (replacer) {
    const processed = new Set();
    const doc = this;
    const m = (key, value) => {
        if (typeof value === "string") {
            if (isContainerId(value) && !processed.has(value)) {
                processed.add(value);
                const container = doc.getContainerById(value);
                if (container == null) {
                    throw new Error(`ContainerID not found: ${value}`);
                }
                const ans = replacer(key, container);
                if (ans === container) {
                    const ans = container.getShallowValue();
                    if (typeof ans === "object") {
                        return run(ans);
                    }
                    return ans;
                }
                if (isContainer(ans)) {
                    throw new Error("Using new container is not allowed in toJsonWithReplacer");
                }
                if (typeof ans === "object" && ans != null) {
                    return run(ans);
                }
                return ans;
            }
        }
        if (typeof value === "object" && value != null) {
            return run(value);
        }
        const ans = replacer(key, value);
        if (isContainer(ans)) {
            throw new Error("Using new container is not allowed in toJsonWithReplacer");
        }
        return ans;
    };
    const run = (layer) => {
        if (Array.isArray(layer)) {
            return layer
                .map((item, index) => {
                return m(index, item);
            })
                .filter((item) => item !== undefined);
        }
        const result = {};
        for (const [key, value] of Object.entries(layer)) {
            const ans = m(key, value);
            if (ans !== undefined) {
                result[key] = ans;
            }
        }
        return result;
    };
    const layer = doc.getShallowValue();
    return run(layer);
};
function idStrToId(idStr) {
    const [counter, peer] = idStr.split("@");
    return {
        counter: parseInt(counter),
        peer: peer,
    };
}
const CALL_PENDING_EVENTS_WRAPPED = Symbol("loro.callPendingEventsWrapped");
function decorateMethod(prototype, method) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, method);
    if (!descriptor || typeof descriptor.value !== "function") {
        return;
    }
    const original = descriptor.value;
    if (original[CALL_PENDING_EVENTS_WRAPPED]) {
        return;
    }
    const wrapped = function (a, b, c) {
        let result;
        try {
            switch (arguments.length) {
                case 0:
                    result = original.call(this);
                    break;
                case 1:
                    result = original.call(this, a);
                    break;
                case 2:
                    result = original.call(this, a, b);
                    break;
                case 3:
                    result = original.call(this, a, b, c);
                    break;
                default:
                    result = Reflect.apply(original, this, arguments);
            }
            return result;
        }
        finally {
            if (result && typeof result.then === "function") {
                result.finally(() => {
                    callPendingEvents();
                });
            }
            else {
                callPendingEvents();
            }
        }
    };
    wrapped[CALL_PENDING_EVENTS_WRAPPED] = true;
    Object.defineProperty(prototype, method, {
        ...descriptor,
        value: wrapped,
    });
}
function decorateMethods(prototype, methods) {
    for (const method of methods) {
        decorateMethod(prototype, method);
    }
}
decorateMethods(LoroDoc.prototype, [
    "setDetachedEditing",
    "attach",
    "detach",
    "fork",
    "forkAt",
    "checkoutToLatest",
    "checkout",
    "commit",
    "tryCommit",
    "getCursorPos",
    "revertTo",
    "export",
    "exportJsonUpdates",
    "exportJsonInIdSpan",
    "importJsonUpdates",
    "import",
    "importUpdateBatch",
    "importBatch",
    "importBatchDetailed",
    "travelChangeAncestors",
    "getChangedContainersIn",
    "diff",
    "applyDiff",
    "setPeerId",
    "compactChangeStore",
]);
decorateMethods(EphemeralStoreWasm.prototype, [
    "set",
    "delete",
    "apply",
    "removeOutdated",
]);
decorateMethods(UndoManager.prototype, ["undo", "redo"]);

export { Awareness, EphemeralStore, Loro, getType, idStrToId, isContainer, isContainerId, newContainerID, newRootContainerID };
// loro-explicit-wasm-reexports
export {
  AwarenessWasm,
  ChangeModifier,
  Cursor,
  EphemeralStoreWasm,
  LORO_VERSION,
  LoroCounter,
  LoroDoc,
  LoroList,
  LoroMap,
  LoroMovableList,
  LoroText,
  LoroTree,
  LoroTreeNode,
  UndoManager,
  VersionVector,
  __wbg_String_8f0eb39a4a4c2f66,
  __wbg_apply_eb9e9b97497f91e4,
  __wbg_buffer_609cc3eee51ed158,
  __wbg_byteLength_e674b853d9c77e1d,
  __wbg_byteLength_ea52ac3de882b483,
  __wbg_call_672a4d21634d4a24,
  __wbg_call_7cccdd69e0791ae2,
  __wbg_call_833bed5770ea2041,
  __wbg_call_b8adc8b1d0a0d8eb,
  __wbg_changemodifier_new,
  __wbg_crypto_574e78ad8b13b65f,
  __wbg_cursor_new,
  __wbg_done_769e5ede4b31c67b,
  __wbg_encodeShortText_c54ce8ed450a63f5,
  __wbg_entries_3265d4158b33e5dc,
  __wbg_entries_c8a90a7ed73e84ce,
  __wbg_error_0573391e225cd35b,
  __wbg_from_2a5d3e218e67aa85,
  __wbg_getOwnPropertySymbols_97eebed6fe6e08be,
  __wbg_getRandomValues_b8f5dbd5f3995a9e,
  __wbg_get_67b2ba62fc30de12,
  __wbg_get_b9b93047fe3cf45b,
  __wbg_getindex_5b00c274b05714aa,
  __wbg_getwithrefkey_1dc361bd10053bfe,
  __wbg_instanceof_ArrayBuffer_e14585432e3737fc,
  __wbg_instanceof_Map_f3469ce2244d2430,
  __wbg_instanceof_Object_7f2dcef8f78644a4,
  __wbg_instanceof_Uint8Array_17156bcf118086a9,
  __wbg_isArray_a1eab7e0d067391b,
  __wbg_isSafeInteger_343e2beeeece1bb0,
  __wbg_iterator_9a24c88df860dc65,
  __wbg_length_a446193dc22c12f8,
  __wbg_length_d56737991078581b,
  __wbg_length_e2d2a49132c1b256,
  __wbg_log_0cc1b7768397bcfe,
  __wbg_log_34488c1be6ae7c0b,
  __wbg_log_cb9e190acc5753fb,
  __wbg_lorocounter_new,
  __wbg_lorolist_new,
  __wbg_loromap_new,
  __wbg_loromovablelist_new,
  __wbg_lorotext_new,
  __wbg_lorotree_new,
  __wbg_lorotreenode_new,
  __wbg_mark_7438147ce31e9d4b,
  __wbg_measure_fb7825c11612c823,
  __wbg_msCrypto_a61aeb35a24c1329,
  __wbg_new_405e22f390576ce2,
  __wbg_new_5e0be73521bc8c17,
  __wbg_new_78feb108b6472713,
  __wbg_new_a12002a7f91c75be,
  __wbg_new_c68d7209be747379,
  __wbg_newnoargs_105ed471475aaf50,
  __wbg_newwithbyteoffsetandlength_d97e637ebe145a9a,
  __wbg_newwithlength_a381634e90c276d4,
  __wbg_newwithlength_c4c419ef0bc8a1f8,
  __wbg_next_25feadfc0913fea9,
  __wbg_next_6574e1a8a62d1055,
  __wbg_node_905d3e251edff8a2,
  __wbg_now_f4edf453a154280e,
  __wbg_ownKeys_3930041068756f1f,
  __wbg_process_dc0fbacc7c1c06f7,
  __wbg_push_737cfc8c1432c2c6,
  __wbg_randomFillSync_ac0988aba3254290,
  __wbg_require_60cc747a6bc5215a,
  __wbg_resolve_4851785c9c5f573d,
  __wbg_set_37837023f3d740e8,
  __wbg_set_3f1d0b984ed272ed,
  __wbg_set_65595bdd868b3009,
  __wbg_set_8fc6bf8a5b1071d1,
  __wbg_set_bb8cecf6a62b9f46,
  __wbg_set_wasm,
  __wbg_setname_6df54b7ebf9404a9,
  __wbg_shortTextCodeUnit_e4ce6a25bf8f1726,
  __wbg_singlePeerImportStatus_5d70373168dc7328,
  __wbg_stateBinary_4f7cd3ea5ab4834c,
  __wbg_stateCid_41d94fec03cdc26d,
  __wbg_stateContainer_db0130b1a7982639,
  __wbg_stateIndex_ce96d65099ece317,
  __wbg_stateOptions_76cbbf821c8d2da4,
  __wbg_stateRootCid_8a7365e1c875071e,
  __wbg_stateSet_582b17dc31e80712,
  __wbg_stateSlice_f7df232cc20cf1e6,
  __wbg_stateValue_dcdd4a8343da711a,
  __wbg_static_accessor_GLOBAL_88a902d13a557d07,
  __wbg_static_accessor_GLOBAL_THIS_56578be7e9f832b0,
  __wbg_static_accessor_SELF_37c5d418e4bf5819,
  __wbg_static_accessor_WINDOW_5de37043a91a9c40,
  __wbg_subarray_aa9065fa9dc5df96,
  __wbg_then_44b73946d2fb3e7d,
  __wbg_value_cd1ffa7b1ab794f1,
  __wbg_versions_c01dfd4722a88165,
  __wbg_versionvector_new,
  __wbg_warn_6d76dd7660ff30b8,
  __wbindgen_as_number,
  __wbindgen_bigint_from_i64,
  __wbindgen_bigint_from_u64,
  __wbindgen_bigint_get_as_i64,
  __wbindgen_boolean_get,
  __wbindgen_cb_drop,
  __wbindgen_closure_wrapper316,
  __wbindgen_closure_wrapper592,
  __wbindgen_debug_string,
  __wbindgen_error_new,
  __wbindgen_in,
  __wbindgen_is_array,
  __wbindgen_is_bigint,
  __wbindgen_is_function,
  __wbindgen_is_null,
  __wbindgen_is_object,
  __wbindgen_is_string,
  __wbindgen_is_undefined,
  __wbindgen_jsval_eq,
  __wbindgen_jsval_loose_eq,
  __wbindgen_memory,
  __wbindgen_number_get,
  __wbindgen_number_new,
  __wbindgen_object_clone_ref,
  __wbindgen_object_drop_ref,
  __wbindgen_rethrow,
  __wbindgen_string_get,
  __wbindgen_string_new,
  __wbindgen_throw,
  __wbindgen_typeof,
  callPendingEvents,
  decodeFrontiers,
  decodeImportBlobMeta,
  encodeFrontiers,
  getGlobalMemoryBudget,
  globalMemoryStats,
  isValidContainerId,
  reclaimGlobalMemory,
  redactJsonUpdates,
  run,
  setDebug,
  setGlobalMemoryBudget,
  tryReclaimGlobalToBudget,
} from "./loro_wasm.js";
//# sourceMappingURL=index.js.map

