import React from 'react';
import { useTheme } from '../hooks';

export default function SettingScreen({ navigation }) {
  const theme = useTheme();
  const back = () => navigation.goBack();
  const nested = () => navigation.navigate('RootStack', { screen: 'Profile' });
  return null;
}

export function SettingFooter() {
  const { push } = useNavigation();
  // destructured generic fn, but target is a known screen -> still detected
  return () => push('Payment');
}
