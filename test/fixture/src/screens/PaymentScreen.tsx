import React from 'react';
import { ROUTES } from '../routes';

export function PaymentScreen({ navigation }) {
  const done = () => navigation.replace(ROUTES.PROFILE);
  const cancel = () => navigation.popToTop();
  return null;
}
