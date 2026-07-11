import React from 'react';
import { useOtherConsumer } from '../viewModel/useOtherConsumer';

export function DeepButton() {
  const { startOtherFlow } = useOtherConsumer();
  return null;
}
