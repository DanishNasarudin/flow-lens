import React from 'react';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import HomeScreen from './screens/HomeScreen';
import { PaymentScreen } from './screens/PaymentScreen';
import SettingScreen from './screens/SettingScreen';
import MyFlowStack from './MyFlowStack';
import { InlineScreen } from './InlineScreen';
import { AiScreen } from './screens/AiScreen';
import { CardScreen } from './screens/CardScreen';
import { DeepScreen } from './screens/DeepScreen';

const Stack = createNativeStackNavigator();

export default function App() {
  return (
    <Stack.Navigator initialRouteName="Home">
      <Stack.Screen name="Home" component={HomeScreen} options={{ title: 'Home' }} />
      <Stack.Screen
        name="Payment"
        component={PaymentScreen}
      />
      <Stack.Screen name="Setting" component={SettingScreen} />
      <Stack.Screen name="Profile" component={ProfileScreen} />
      <Stack.Screen name="MyFlow" options={{ headerShown: false }}>
        {(props) => <MyFlowStack {...props} extra />}
      </Stack.Screen>
      <Stack.Screen name="Inline" component={() => <InlineScreen />} />
      <Stack.Screen name="Ai" component={AiScreen} />
      <Stack.Screen name="Card" component={CardScreen} />
      <Stack.Screen name="Deep" component={DeepScreen} />
    </Stack.Navigator>
  );
}

function ProfileScreen() {
  return null;
}
