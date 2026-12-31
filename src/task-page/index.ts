// The entry point for the task page (D-96). createTaskPage is for the service; TaskPageStore lets the admin console see
// who is signed in and sign out a device.
// The functions for encryption are for tests that play the browser.

export type { Ask, Detail, List, Reply, Request, Room } from './protocol.ts';
export { answered, asked, hex, join, open, random, seal, unhex } from './seal.ts';
export { createTaskPage, type TaskPage, type TaskPageOptions } from './service.ts';
export { type SignedIn, TaskPageStore } from './store.ts';
