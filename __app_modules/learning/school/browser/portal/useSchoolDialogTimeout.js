import { useCallback, useEffect, useRef, useState } from 'react';

export function useSchoolDialogTimeout(timeoutMs, onClose) {
  const [secondsLeft, setSecondsLeft] = useState(Math.ceil(timeoutMs / 1000));
  const [activity, setActivity] = useState(0);
  const close = useRef(onClose);
  close.current = onClose;
  const reset = useCallback(() => setActivity(value => value + 1), []);

  useEffect(() => {
    setSecondsLeft(Math.ceil(timeoutMs / 1000));
    const deadline = Date.now() + timeoutMs;
    const ticker = setInterval(() => setSecondsLeft(Math.max(0, Math.ceil((deadline - Date.now()) / 1000))), 1000);
    const timeout = setTimeout(() => close.current(), timeoutMs);
    return () => {
      clearInterval(ticker);
      clearTimeout(timeout);
    };
  }, [activity, timeoutMs]);

  return { secondsLeft, reset };
}
