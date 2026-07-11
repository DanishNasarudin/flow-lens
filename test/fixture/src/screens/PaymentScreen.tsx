import React from 'react';
import { ROUTES } from '../routes';
import { PayFooter } from '../components/PayFooter';

export function PaymentScreen({ navigation }) {
  const done = () => navigation.replace(ROUTES.PROFILE);
  const cancel = () => navigation.popToTop();
  return <PayFooter />;
}
