
const ImportStatusMap = Map;
const setImportStatus = Function.call.bind(Map.prototype.set);
export function singlePeerImportStatus(peer, start, end) {
    const success = new ImportStatusMap();
    setImportStatus(success, peer, { start, end });
    return { success, pending: null };
}
