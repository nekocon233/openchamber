import React from 'react';
import { createFrameRetryRunner, type FrameRetryRunner } from '@/lib/timing/animationFrame';

export function useFrameRetry(): FrameRetryRunner {
  const [runner] = React.useState(createFrameRetryRunner);

  React.useEffect(() => () => {
    runner.cancel();
  }, [runner]);

  return runner;
}
