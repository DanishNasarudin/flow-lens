import React from 'react';
import { View, Button } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useCheckout } from '../hooks/useCheckout';

export default function HomeScreen() {
  const navigation = useNavigation();
  const { goPayment, goHomePay } = useCheckout();
  goPayment();
  return (
    <View>
      <Button title="Pay" onPress={() => navigation.navigate('Payment')} />
      <Button title="Settings" onPress={() => navigation.navigate('Setting')} />
    </View>
  );
}
