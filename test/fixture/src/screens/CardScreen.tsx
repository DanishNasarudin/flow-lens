import React from 'react';
import { useOtherConsumer } from '../viewModel/useOtherConsumer';

export function CardScreen() {
  const { startOtherFlow } = useOtherConsumer();
  return null;
}
