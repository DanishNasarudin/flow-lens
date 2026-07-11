import { useFlow } from '../hooks';

export function useAiBridge() {
  const { startDistFlow } = useFlow();
  const openDistribution = () => startDistFlow({ referralSource: 'ai' });
  return { openDistribution };
}
