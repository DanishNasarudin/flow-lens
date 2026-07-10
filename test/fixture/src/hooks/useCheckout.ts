import { useNavigation } from '@react-navigation/native';

export function useCheckout() {
  const navigation = useNavigation();
  return () => navigation.push('Payment');
}
