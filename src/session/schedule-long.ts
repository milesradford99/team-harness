// Reminders while a run of a scheduled task takes long (D-101): one each time another full period has passed since it
// started, until the work is done.
export async function everyNotice<T>(
  startedAt: number,
  periodMs: number,
  tell: (periods: number) => void,
  work: () => Promise<T>,
): Promise<T> {
  const passed = () => Math.floor(Math.max(0, Date.now() - startedAt) / periodMs);
  let told = passed();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    const look = () => {
      const now = passed();
      if (now > told) {
        told = now;
        tell(told);
      }
      arm();
    };
    timer = setTimeout(look, Math.max(0, startedAt + (told + 1) * periodMs - Date.now())).unref();
  };
  arm();
  try {
    return await work();
  } finally {
    clearTimeout(timer);
  }
}
