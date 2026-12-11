interface Job<T> {
  key: string;
  foreground: boolean;
  read: () => Promise<T>;
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
  running: boolean;
}

/** At most two operations, including one background read; queued foreground work takes precedence. */
export function createGalleryReadQueue<T>() {
  const jobs = new Map<string, Job<T>>();
  let active = 0;
  let backgroundActive = false;
  function drain() {
    while (active < 2) {
      const waiting = [...jobs.values()].filter((job) => !job.running);
      const job =
        waiting.find((item) => item.foreground) ?? (!backgroundActive ? waiting[0] : undefined);
      if (!job) return;
      job.running = true;
      const background = !job.foreground;
      if (background) backgroundActive = true;
      active += 1;
      void job
        .read()
        .then(job.resolve, job.reject)
        .finally(() => {
          jobs.delete(job.key);
          active -= 1;
          if (background) backgroundActive = false;
          drain();
        });
    }
  }
  return {
    acquire(key: string, read: () => Promise<T>, foreground = true): Promise<T> {
      const existing = jobs.get(key);
      if (existing) {
        existing.foreground ||= foreground;
        drain();
        return existing.promise;
      }
      let resolve!: (value: T) => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<T>((yes, no) => {
        resolve = yes;
        reject = no;
      });
      jobs.set(key, { key, foreground, read, promise, resolve, reject, running: false });
      drain();
      return promise;
    },
  };
}
