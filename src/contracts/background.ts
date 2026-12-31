// The contract for background tasks (session and executor, D-102): commands and web services that keep running after a
// turn ends or the service restarts.
// Registration, time limits and waking the task belong to the session layer; keeping it alive and cleaning up belong to
// the executor, and the session layer does not know that systemd is behind it.

export interface BackgroundJob {
  /** The identifier it is registered under: unique, letters and digits. */
  key: string;
  /** What the shell runs; may have several lines. */
  command: string;
  /** The directory it runs in, an absolute path. */
  dir: string;
  /**
   * A service that stays up: restarted when it exits abnormally, and only considered stopped after several failures in
   * a row.
   */
  serve: boolean;
  /** Stopped at this time (ms), even when the service is not there. */
  until: number;
}

/**
 * code: the exit code or the name of the signal; missing if unknown.
 * gone: no record of it ending, yet it is not running, for example because the machine restarted or it was interrupted
 * between registration and start.
 */
export type BackgroundState =
  { state: 'running' } | { state: 'ended'; how: 'exit' | 'signal' | 'timeout'; code?: string } | { state: 'gone' };

export interface BackgroundJobs {
  /** Starts it; starting the same key again starts over. Throws if it cannot start. */
  start(job: BackgroundJob): Promise<void>;
  /** Its state now. Throws if it cannot be determined: not knowing is not the same as stopped. */
  look(key: string): Promise<BackgroundState>;
  /** Changes the expiry without interrupting it. Throws if it is not running. */
  limit(key: string, until: number): Promise<void>;
  /** Stops it and every process it started; already stopped is not an error. */
  stop(key: string): Promise<void>;
  /** The end of the log, and the file holding all of it. */
  log(key: string): { tail: string; file: string };
  /**
   * The URL of the program listening on this port on this machine; inside means other machines on the internal network
   * can open it too. undefined if there is none.
   */
  address(port: number): Promise<{ url: string; inside: boolean } | undefined>;
  /**
   * Called when the service starts: stops those that are not registered and deletes logs of those that ended long ago.
   * registered is asked at that moment, because new ones may start during the cleanup.
   */
  tidy(registered: (key: string) => boolean): Promise<void>;
}
