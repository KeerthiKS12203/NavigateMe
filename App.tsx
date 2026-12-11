import React from 'react';
import {
  NavigationProvider,
  TaskRemovedBehavior,
} from '@googlemaps/react-native-navigation-sdk';
import NavigationScreen from './NavigationScreen';

export default function App(): React.JSX.Element {
  return (
    <NavigationProvider
      termsAndConditionsDialogOptions={{
        title: 'NavigateMe',
        companyName: 'NavigateMe',
        showOnlyDisclaimer: false,
      }}
      taskRemovedBehavior={TaskRemovedBehavior.CONTINUE_SERVICE}>
      <NavigationScreen />
    </NavigationProvider>
  );
}
