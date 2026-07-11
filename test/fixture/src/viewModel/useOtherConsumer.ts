import { useFlow } from '../hooks';

export function useOtherConsumer() {
  const { startOtherFlow } = useFlow();
  return { startOtherFlow };
}
