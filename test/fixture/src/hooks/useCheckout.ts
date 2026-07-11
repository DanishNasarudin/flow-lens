import { useNavigation } from '@react-navigation/native';

export function useCheckout() {
  const navigation = useNavigation();
  const goPayment = () => navigation.push('Payment');
  const goProfile = () => navigation.push('Profile');
  return { goPayment, goProfile };
}
