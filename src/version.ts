// A constant, not a read of package.json, so that modules the trace viewer
// runs in a browser can import it. test/version.test.ts asserts it equals
// the manifest's version, so the wedge line and session_start still report
// the version that is actually running.
export const VERSION: string = '0.1.0';
