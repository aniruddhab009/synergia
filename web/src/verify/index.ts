// The browser verifier's lazy entry: loaded when the Check view first needs it, so Ed25519 stays out of the main
// chunk (plan §11.3).
export { fetchBundle, pythonVerify } from "./bundle";
export { editAward, ledgerBlocks } from "./tamper";
export { verifyBundle } from "./verify";
