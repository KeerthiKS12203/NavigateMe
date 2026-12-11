import {useCallback, useEffect, useRef, useState} from 'react';
import {Platform} from 'react-native';
import Tts, {type Options} from 'react-native-tts';

export type VoiceGender = 'male' | 'female';

export interface ManeuverData {
  maneuver: string;
  fullRoadName?: string;
  distanceFromPrevStepMeters?: number;
  remainingDistanceMeters?: number;
  stepNumber?: number;
  rawGoogleManeuver: string;
  phase: 'step_begin' | 'final_approach';
}

interface UseVoiceAgentOptions {
  apiKey?: string;
  model?: string;
  voiceGender?: VoiceGender;
  preferredVoiceId?: string;
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{text?: string}>;
    };
  }>;
}

const DEFAULT_MODEL = 'gemini-2.5-flash';
const LLM_TIMEOUT_MS = 1500;

const SYSTEM_PROMPT =
  'Rewrite the supplied Google maneuver as one natural, concise spoken direction. ' +
  'Return only the sentence, under 15 words, with no labels or markdown. ' +
  'Keep road names and the turn direction accurate.';

function spokenTextFromGemini(payload: GeminiResponse): string {
  return payload.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? '';
}

export function useVoiceAgent({
  apiKey,
  model = DEFAULT_MODEL,
  voiceGender = 'female',
  preferredVoiceId,
}: UseVoiceAgentOptions) {
  const [isMuted, setIsMuted] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const isMutedRef = useRef(false);
  const mountedRef = useRef(true);
  const lastDirectionRef = useRef('');
  const activeRequestRef = useRef(0);
  const activeControllerRef = useRef<AbortController | null>(null);
  const voiceIdRef = useRef(preferredVoiceId);

  useEffect(() => {
    voiceIdRef.current = preferredVoiceId;
  }, [preferredVoiceId]);

  useEffect(() => {
    mountedRef.current = true;

    const handleStart = () => {
      if (mountedRef.current) {
        setIsSpeaking(true);
      }
    };
    const handleFinished = () => {
      if (mountedRef.current) {
        setIsSpeaking(false);
      }
    };

    Tts.addEventListener('tts-start', handleStart);
    Tts.addEventListener('tts-finish', handleFinished);
    Tts.addEventListener('tts-cancel', handleFinished);
    Tts.addEventListener('tts-error', handleFinished);

    const configureTts = async () => {
      await Tts.getInitStatus();
      await Tts.setDucking(true);
      await Tts.setDefaultLanguage('en-US');
      await Tts.setDefaultRate(0.52);
      await Tts.setDefaultPitch(voiceGender === 'male' ? 0.9 : 1.1);
      if (voiceIdRef.current) {
        await Tts.setDefaultVoice(voiceIdRef.current);
      }
    };

    void configureTts().catch(error => {
      console.error('Unable to initialize text-to-speech', error);
    });

    return () => {
      mountedRef.current = false;
      activeRequestRef.current += 1;
      activeControllerRef.current?.abort();
      Tts.removeEventListener('tts-start', handleStart);
      Tts.removeEventListener('tts-finish', handleFinished);
      Tts.removeEventListener('tts-cancel', handleFinished);
      Tts.removeEventListener('tts-error', handleFinished);
      void Tts.stop().catch(error => {
        console.error('Unable to stop text-to-speech', error);
      });
    };
  }, [voiceGender]);

  const speakText = useCallback((text: string) => {
    if (!mountedRef.current || isMutedRef.current || text.length === 0) {
      return;
    }

    lastDirectionRef.current = text;
    setIsSpeaking(true);

    const start = () => {
      if (!mountedRef.current || isMutedRef.current) {
        return;
      }

      const voiceId = voiceIdRef.current;
      const options: Options | undefined = voiceId
        ? {
            iosVoiceId: voiceId,
            rate: 0.52,
            androidParams: {
              KEY_PARAM_STREAM: 'STREAM_MUSIC',
              KEY_PARAM_VOLUME: 1,
              KEY_PARAM_PAN: 0,
            },
          }
        : undefined;

      try {
        Tts.speak(text, options);
      } catch (error) {
        setIsSpeaking(false);
        console.error('Text-to-speech failed', error);
      }
    };

    void Tts.stop()
      .then(start)
      .catch(error => {
        setIsSpeaking(false);
        console.error('Unable to reset text-to-speech', error);
      });
  }, []);

  const speakManeuver = useCallback(
    async (data: ManeuverData): Promise<void> => {
      const requestId = activeRequestRef.current + 1;
      activeRequestRef.current = requestId;
      activeControllerRef.current?.abort();

      const controller = new AbortController();
      activeControllerRef.current = controller;
      setIsSpeaking(true);

      const rawDirection =
        data.rawGoogleManeuver.trim() || data.maneuver.replace(/_/g, ' ');

      if (!apiKey) {
        console.warn('GEMINI_API_KEY is missing; using the raw maneuver.');
        speakText(rawDirection);
        return;
      }

      let timeoutId: ReturnType<typeof setTimeout> | undefined;

      try {
        const timeoutPromise = new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => {
            controller.abort();
            reject(new Error('Gemini request timed out'));
          }, LLM_TIMEOUT_MS);
        });

        const endpoint =
          `https://generativelanguage.googleapis.com/v1beta/models/` +
          `${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

        const response = await Promise.race([
          fetch(endpoint, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            signal: controller.signal,
            body: JSON.stringify({
              system_instruction: {
                parts: [{text: SYSTEM_PROMPT}],
              },
              contents: [
                {
                  role: 'user',
                  parts: [{text: JSON.stringify(data)}],
                },
              ],
              generationConfig: {
                candidateCount: 1,
                temperature: 0.2,
                maxOutputTokens: 40,
                responseMimeType: 'text/plain',
              },
            }),
          }),
          timeoutPromise,
        ]);

        if (!response.ok) {
          throw new Error(`Gemini request failed with ${response.status}`);
        }

        const payload: GeminiResponse = await response.json();
        const rewritten = spokenTextFromGemini(payload);
        if (!rewritten) {
          throw new Error('Gemini returned an empty direction');
        }

        if (requestId === activeRequestRef.current) {
          speakText(rewritten);
        }
      } catch (error) {
        if (requestId !== activeRequestRef.current) {
          return;
        }
        console.error('Gemini direction rewrite failed; using fallback', error);
        speakText(rawDirection);
      } finally {
        if (timeoutId !== undefined) {
          clearTimeout(timeoutId);
        }
      }
    },
    [apiKey, model, speakText],
  );

  const toggleMute = useCallback(() => {
    setIsMuted(previous => {
      const next = !previous;
      isMutedRef.current = next;
      if (next) {
        setIsSpeaking(false);
        void Tts.stop().catch(error => {
          console.error('Unable to mute text-to-speech', error);
        });
      }
      return next;
    });
  }, []);

  const repeatLastDirection = useCallback(() => {
    if (lastDirectionRef.current) {
      speakText(lastDirectionRef.current);
    }
  }, [speakText]);

  return {
    isMuted,
    isSpeaking,
    repeatLastDirection,
    speakManeuver,
    toggleMute,
  };
}
