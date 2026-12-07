const os = require("os");
const path = require("path");

const IME_CEVI = "btt-statistika";

const POT_CEVI = process.platform === "win32"
  ? "\\\\.\\pipe\\" + IME_CEVI
  : path.join(os.tmpdir(), IME_CEVI + ".sock");

module.exports = { POT_CEVI };
