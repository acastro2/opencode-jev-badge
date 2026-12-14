// Package root: the server half of the plugin.
//
// OpenCode loads the root entrypoint for the server first, so the package must
// export a default definition with an id and a setup function. This half does
// nothing; the badge and the toast live in ./tui.js, which the CLI loads through
// the "./tui" export.
export default {
  id: "opencode.jev",
  setup() {},
}
