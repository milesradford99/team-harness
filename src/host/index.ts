// What the service in the virtual machine needs to know about the program outside (D-122). The rest of this module runs
// on the Mac or Windows computer, not in the service.
// For the test that compares it with the service's own.
export { isInternal } from './network.ts';
export { CONSOLE_PORT, type FromHost, type FromService, lines, OPEN_MARK, type Open, PROTOCOL } from './protocol.ts';
