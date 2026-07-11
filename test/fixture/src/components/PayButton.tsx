import React from 'react';
import { useNavigation } from '@react-navigation/native';

export function PayButton() {
  const navigation = useNavigation();
  const handlePress = () => navigation.navigate('Setting');
  return null;
}
