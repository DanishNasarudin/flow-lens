import { useNavigation } from '@react-navigation/native';

export function useCheckout() {
  const navigation = useNavigation();
  const goPayment = () => navigation.push('Payment');
  // duplicate of a navigation HomeScreen also does directly — the deeplink
  // must prefer HomeScreen's own call site
  const goHomePay = () => navigation.navigate('Payment');
  const goProfile = () => {
    // nested handler: the anchor must resolve to goProfile (API name), not
    // onPress — otherwise every screen with an onPress JSX prop matches
    const onPress = () => navigation.push('Profile');
    return onPress;
  };
  return { goPayment, goHomePay, goProfile };
}
