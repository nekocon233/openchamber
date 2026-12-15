export interface CoalescedFrameScheduler {
  schedule: () => void;
  cancel: () => void;
}

export function createCoalescedFrameScheduler(callback: () => void): CoalescedFrameScheduler {
  let frameId: number | null = null;
  return {
    schedule() {
      if (frameId !== null) return;
      frameId = requestAnimationFrame(() => {
        frameId = null;
        callback();
      });
    },
    cancel() {
      if (frameId === null) return;
      cancelAnimationFrame(frameId);
      frameId = null;
    },
  };
}

export interface FrameRetryRunner {
  start: (options: {
    step: () => boolean;
    maxWaitMs: number;
    cancelOnElement?: HTMLElement | null;
  }) => void;
  cancel: () => void;
}

interface ActiveFrameRetryJob {
  frameId: number | null;
  cleanup: () => void;
}

export function createFrameRetryRunner(): FrameRetryRunner {
  let activeJob: ActiveFrameRetryJob | null = null;

  const cancel = () => {
    const job = activeJob;
    if (!job) return;
    if (job.frameId !== null) cancelAnimationFrame(job.frameId);
    job.cleanup();
    activeJob = null;
  };

  const start: FrameRetryRunner['start'] = ({ step, maxWaitMs, cancelOnElement }) => {
    cancel();
    const stopOnUserInput = () => cancel();
    if (cancelOnElement) {
      cancelOnElement.addEventListener('wheel', stopOnUserInput, { passive: true, once: true });
      cancelOnElement.addEventListener('pointerdown', stopOnUserInput, { passive: true, once: true });
      cancelOnElement.addEventListener('touchstart', stopOnUserInput, { passive: true, once: true });
    }
    const deadline = performance.now() + maxWaitMs;
    const job: ActiveFrameRetryJob = {
      frameId: null,
      cleanup: () => {
        if (!cancelOnElement) return;
        cancelOnElement.removeEventListener('wheel', stopOnUserInput);
        cancelOnElement.removeEventListener('pointerdown', stopOnUserInput);
        cancelOnElement.removeEventListener('touchstart', stopOnUserInput);
      },
    };
    activeJob = job;

    const attempt = () => {
      job.frameId = null;
      if (activeJob !== job) return;
      if (step()) {
        cancel();
        return;
      }
      if (performance.now() < deadline) {
        job.frameId = requestAnimationFrame(attempt);
      } else {
        cancel();
      }
    };
    job.frameId = requestAnimationFrame(attempt);
  };

  return { start, cancel };
}
