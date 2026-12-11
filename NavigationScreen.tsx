import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Config from 'react-native-config';
import {GooglePlacesAutocomplete} from 'react-native-google-places-autocomplete';
import {
  check,
  PERMISSIONS,
  request,
  RESULTS,
} from 'react-native-permissions';
import {
  AudioGuidance,
  CameraPerspective,
  Maneuver,
  NavigationNightMode,
  NavigationSessionStatus,
  NavigationUIEnabledPreference,
  NavigationView,
  RouteStatus,
  TravelMode,
  useNavigation,
  type NavigationViewController,
  type TurnByTurnEvent,
} from '@googlemaps/react-native-navigation-sdk';
import {
  useVoiceAgent,
  type ManeuverData,
  type VoiceGender,
} from './useVoiceAgent';

interface VoiceHudProps {
  isMuted: boolean;
  isSpeaking: boolean;
  onRepeat: () => void;
  onToggleMute: () => void;
}

function VoiceHud({
  isMuted,
  isSpeaking,
  onRepeat,
  onToggleMute,
}: VoiceHudProps): React.JSX.Element {
  const pulse = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!isSpeaking) {
      pulse.stopAnimation();
      pulse.setValue(0);
      return;
    }

    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 650,
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: 650,
          useNativeDriver: true,
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [isSpeaking, pulse]);

  const scale = pulse.interpolate({
    inputRange: [0, 1],
    outputRange: [0.86, 1.18],
  });

  return (
    <View style={styles.hud}>
      {isSpeaking ? (
        <Animated.View
          accessibilityLabel="Voice agent is speaking"
          style={[
            styles.speakingIndicator,
            {
              opacity: pulse,
              transform: [{scale}],
            },
          ]}
        />
      ) : null}
      <Pressable
        accessibilityRole="button"
        onPress={onToggleMute}
        style={({pressed}) => [
          styles.hudButton,
          pressed ? styles.hudButtonPressed : null,
        ]}>
        <Text style={styles.hudButtonText}>
          {isMuted ? 'Unmute' : 'Mute'}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={onRepeat}
        style={({pressed}) => [
          styles.hudButton,
          pressed ? styles.hudButtonPressed : null,
        ]}>
        <Text style={styles.hudButtonText}>Repeat Last Direction</Text>
      </Pressable>
    </View>
  );
}

async function requestLocationPermission(): Promise<boolean> {
  const permission =
    Platform.OS === 'ios'
      ? PERMISSIONS.IOS.LOCATION_ALWAYS
      : PERMISSIONS.ANDROID.ACCESS_FINE_LOCATION;
  const current = await check(permission);
  const result =
    current === RESULTS.GRANTED
      ? current
      : await request(permission);
  return result === RESULTS.GRANTED;
}

function maneuverLabel(maneuver: Maneuver): string {
  return Maneuver[maneuver] ?? 'UNKNOWN';
}

export default function NavigationScreen(): React.JSX.Element {
  const {
    navigationController,
    removeAllListeners,
    setOnArrival,
    setOnLocationChanged,
    setOnTurnByTurn,
  } = useNavigation();

  const voiceGender: VoiceGender =
    Config.TTS_VOICE_GENDER === 'male' ? 'male' : 'female';
  const preferredVoiceId =
    voiceGender === 'male'
      ? Config.TTS_MALE_VOICE_ID
      : Config.TTS_FEMALE_VOICE_ID;

  const {
    isMuted,
    isSpeaking,
    repeatLastDirection,
    speakManeuver,
    toggleMute,
  } = useVoiceAgent({
    apiKey: Config.GEMINI_API_KEY,
    model: Config.GEMINI_MODEL,
    voiceGender,
    preferredVoiceId,
  });

  const [isReady, setIsReady] = useState(false);
  const [statusMessage, setStatusMessage] = useState(
    'Preparing navigation...',
  );
  const locationReadyRef = useRef(false);
  const navigationViewControllerRef =
    useRef<NavigationViewController | null>(null);
  const lastStepKeyRef = useRef<string | null>(null);
  const approachSpokenForStepRef = useRef<string | null>(null);

  const applyTilt = useCallback(() => {
    const controller = navigationViewControllerRef.current;
    if (!controller) {
      return;
    }
    void controller
      .setFollowingPerspective(CameraPerspective.TILTED)
      .catch(error => {
        console.error('Unable to set the 3D navigation camera', error);
      });
  }, []);

  const handleViewControllerCreated = useCallback(
    (controller: NavigationViewController) => {
      navigationViewControllerRef.current = controller;
      applyTilt();
    },
    [applyTilt],
  );

  const handleTurnByTurn = useCallback(
    (turnByTurnEvents: TurnByTurnEvent[]) => {
      const event = turnByTurnEvents[turnByTurnEvents.length - 1];
      const currentStep = event?.currentStep;
      if (!currentStep) {
        return;
      }

      const maneuver = maneuverLabel(currentStep.maneuver);
      const rawGoogleManeuver =
        currentStep.instruction?.trim() ||
        maneuver.toLowerCase().replace(/_/g, ' ');
      const stepKey =
        currentStep.stepNumber !== undefined
          ? `step-${currentStep.stepNumber}`
          : `${currentStep.maneuver}-${currentStep.instruction ?? ''}`;

      const data: ManeuverData = {
        maneuver,
        fullRoadName: currentStep.fullRoadName,
        distanceFromPrevStepMeters:
          currentStep.distanceFromPrevStepMeters,
        remainingDistanceMeters:
          event.distanceToCurrentStepMeters,
        stepNumber: currentStep.stepNumber,
        rawGoogleManeuver,
        phase: 'step_begin',
      };

      if (lastStepKeyRef.current !== stepKey) {
        lastStepKeyRef.current = stepKey;
        approachSpokenForStepRef.current = null;
        void speakManeuver(data);
      }

      const remaining = event.distanceToCurrentStepMeters;
      if (
        remaining !== undefined &&
        remaining <= 150 &&
        remaining >= 0 &&
        approachSpokenForStepRef.current !== stepKey
      ) {
        approachSpokenForStepRef.current = stepKey;
        void speakManeuver({...data, phase: 'final_approach'});
      }
    },
    [speakManeuver],
  );

  useEffect(() => {
    let cancelled = false;

    setOnLocationChanged(() => {
      locationReadyRef.current = true;
    });
    setOnTurnByTurn(handleTurnByTurn);
    setOnArrival(() => {
      void navigationController.stopGuidance();
    });

    const initialize = async () => {
      try {
        const locationGranted = await requestLocationPermission();
        if (!locationGranted) {
          setStatusMessage('Location permission is required.');
          return;
        }

        const termsAccepted =
          await navigationController.showTermsAndConditionsDialog();
        if (!termsAccepted) {
          setStatusMessage('Navigation terms were not accepted.');
          return;
        }

        const status = await navigationController.init();
        if (status !== NavigationSessionStatus.OK) {
          setStatusMessage(`Navigation initialization failed: ${status}`);
          return;
        }

        await navigationController.setAudioGuidanceType(
          AudioGuidance.SILENT,
        );
        if (!cancelled) {
          setIsReady(true);
          setStatusMessage('Search for a destination.');
        }
      } catch (error) {
        console.error('Navigation initialization failed', error);
        if (!cancelled) {
          setStatusMessage('Navigation initialization failed.');
        }
      }
    };

    void initialize();

    return () => {
      cancelled = true;
      removeAllListeners();
      void navigationController.cleanup().catch(error => {
        console.error('Navigation cleanup failed', error);
      });
    };
  }, [
    handleTurnByTurn,
    navigationController,
    removeAllListeners,
    setOnArrival,
    setOnLocationChanged,
    setOnTurnByTurn,
  ]);

  const handleDestinationPress = useCallback(
    async (
      data: {description: string},
      details: {geometry: {location: {lat: number; lng: number}}} | null,
    ) => {
      if (!details) {
        setStatusMessage('Destination details were unavailable.');
        return;
      }
      if (!isReady || !locationReadyRef.current) {
        setStatusMessage('Waiting for the current location...');
        return;
      }

      setStatusMessage('Calculating route...');
      try {
        const routeStatus = await navigationController.setDestination(
          {
            title: data.description,
            position: {
              lat: details.geometry.location.lat,
              lng: details.geometry.location.lng,
            },
          },
          {
            routingOptions: {
              travelMode: TravelMode.DRIVING,
              avoidFerries: false,
              avoidTolls: false,
              avoidHighways: false,
            },
            displayOptions: {showDestinationMarkers: true},
          },
        );

        if (routeStatus !== RouteStatus.OK) {
          setStatusMessage(`Route unavailable: ${routeStatus}`);
          return;
        }

        await navigationController.setAudioGuidanceType(
          AudioGuidance.SILENT,
        );
        await navigationController.startGuidance();
        setStatusMessage('Navigation started.');
      } catch (error) {
        console.error('Unable to start navigation', error);
        setStatusMessage('Unable to start navigation.');
      }
    },
    [isReady, navigationController],
  );

  return (
    <View style={styles.screen}>
      <NavigationView
        buildingsEnabled
        footerEnabled
        headerEnabled
        navigationNightMode={NavigationNightMode.AUTO}
        navigationUIEnabledPreference={
          NavigationUIEnabledPreference.AUTOMATIC
        }
        onMapReady={applyTilt}
        onNavigationViewControllerCreated={handleViewControllerCreated}
        recenterButtonEnabled
        reportIncidentButtonEnabled
        speedLimitIconEnabled
        speedometerEnabled
        style={styles.navigationView}
        trafficEnabled
        trafficIncidentCardsEnabled
        trafficPromptsEnabled
        tripProgressBarEnabled
      />

      <View style={styles.searchContainer}>
        <GooglePlacesAutocomplete
          debounce={300}
          enablePoweredByContainer
          fetchDetails
          minLength={2}
          onFail={error => {
            console.error('Places autocomplete failed', error);
            setStatusMessage('Destination search failed.');
          }}
          onPress={handleDestinationPress}
          onTimeout={() =>
            setStatusMessage('Destination search timed out.')
          }
          placeholder="Search destination"
          query={{
            key: Config.GOOGLE_MAPS_API_KEY ?? '',
            language: 'en',
          }}
          styles={{
            container: styles.search,
            textInputContainer: styles.searchInputContainer,
            textInput: styles.searchInput,
            listView: styles.searchList,
            row: styles.searchRow,
            description: styles.searchDescription,
          }}
          textInputProps={{
            autoCorrect: false,
            editable: isReady,
            placeholderTextColor: '#6B7280',
            returnKeyType: 'search',
          }}
        />
      </View>

      {statusMessage ? (
        <View pointerEvents="none" style={styles.statusContainer}>
          <Text style={styles.statusText}>{statusMessage}</Text>
        </View>
      ) : null}

      <VoiceHud
        isMuted={isMuted}
        isSpeaking={isSpeaking}
        onRepeat={repeatLastDirection}
        onToggleMute={toggleMute}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#111827',
  },
  navigationView: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  searchContainer: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 54 : 18,
    left: 16,
    right: 16,
    zIndex: 10,
  },
  search: {
    width: '100%',
  },
  searchInputContainer: {
    backgroundColor: 'transparent',
  },
  searchInput: {
    height: 52,
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
    color: '#111827',
    fontSize: 16,
    paddingHorizontal: 16,
    elevation: 5,
    shadowColor: '#000000',
    shadowOffset: {width: 0, height: 2},
    shadowOpacity: 0.25,
    shadowRadius: 4,
  },
  searchList: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    marginTop: 6,
    overflow: 'hidden',
  },
  searchRow: {
    paddingHorizontal: 12,
  },
  searchDescription: {
    color: '#111827',
  },
  statusContainer: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 104,
    alignItems: 'center',
  },
  statusText: {
    borderRadius: 12,
    backgroundColor: 'rgba(17,24,39,0.86)',
    color: '#FFFFFF',
    fontSize: 13,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  hud: {
    position: 'absolute',
    right: 16,
    bottom: 92,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 18,
    backgroundColor: 'rgba(17,24,39,0.86)',
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  speakingIndicator: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: '#22C55E',
  },
  hudButton: {
    borderRadius: 12,
    backgroundColor: '#374151',
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  hudButtonPressed: {
    opacity: 0.72,
  },
  hudButtonText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
  },
});
