import { useNavigation } from '@react-navigation/native';

export function useFlow() {
  const navigation = useNavigation();
  const startDistFlow = (params: any) => {
    const { referralSource } = params;
    navigation.navigate('Profile', { referralSource });
  };
  const startOtherFlow = () => {
    navigation.navigate('Inline');
  };
  return { startDistFlow, startOtherFlow };
}
