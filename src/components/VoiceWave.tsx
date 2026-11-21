// A soft, translucent sound wave: rings that swell with the loudness of what the microphone
// hears. Purely visual; with reduced motion on it shows a still ring that only brightens.
import React, { useEffect, useRef } from 'react';
import { Animated, Easing, Text, View, type ViewStyle } from 'react-native';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import { usePalette } from '../theme';
import { useReducedMotion } from './ui';

// the recogniser reports loudness in dB, roughly -2 (silence) to 10 (loud speech)
const level = (db: number) => Math.max(0, Math.min(1, (db + 1) / 10));

const RINGS = [
  { reach: 0.55, opacity: 0.28 },
  { reach: 0.95, opacity: 0.18 },
  { reach: 1.4, opacity: 0.1 },
];

export default function VoiceWave(props: { active: boolean; size?: number; icon?: string; style?: ViewStyle }) {
  const p = usePalette();
  const reduced = useReducedMotion();
  const size = props.size ?? 72;
  const loud = useRef(new Animated.Value(0)).current;
  const breath = useRef(new Animated.Value(0)).current;

  // follow the microphone's loudness while listening
  useEffect(() => {
    if (!props.active) {
      Animated.timing(loud, { toValue: 0, duration: 300, useNativeDriver: true }).start();
      return;
    }
    let sub: { remove: () => void } | null = null;
    try {
      sub = ExpoSpeechRecognitionModule.addListener('volumechange', (e: { value: number }) => {
        Animated.timing(loud, {
          toValue: level(e.value),
          duration: 110,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }).start();
      });
    } catch {
      // no loudness events here (some browsers): the slow breathing below still shows it is on
    }
    return () => sub?.remove();
  }, [props.active, loud]);

  // a slow breathing pulse, so the wave is alive even between words
  useEffect(() => {
    if (!props.active || reduced) {
      breath.stopAnimation();
      breath.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(breath, { toValue: 1, duration: 1400, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(breath, { toValue: 0, duration: 1400, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [props.active, reduced, breath]);

  const box = size * 2.6;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[{ width: box, height: box, alignItems: 'center', justifyContent: 'center' }, props.style]}
    >
      {RINGS.map((ring, i) => {
        const scale = reduced
          ? 1 + ring.reach * 0.5
          : Animated.add(1 + ring.reach * 0.15, Animated.add(Animated.multiply(loud, ring.reach), Animated.multiply(breath, 0.06 * (i + 1))));
        const opacity = props.active ? Animated.add(ring.opacity * 0.5, Animated.multiply(loud, ring.opacity)) : 0;
        return (
          <Animated.View
            key={i}
            style={{
              position: 'absolute',
              width: size,
              height: size,
              borderRadius: size / 2,
              backgroundColor: i === 1 ? p.accent2 : p.accent,
              borderWidth: 1,
              borderColor: p.accent,
              opacity,
              transform: [{ scale }],
            }}
          />
        );
      })}
      <View
        style={{
          width: size * 0.62,
          height: size * 0.62,
          borderRadius: size,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: props.active ? p.accent : p.cardAlt,
          borderWidth: p.border,
          borderColor: p.accent,
        }}
      >
        <Text style={{ fontSize: size * 0.26, color: props.active ? p.accentText : p.accent }}>{props.icon ?? '🎙'}</Text>
      </View>
    </View>
  );
}
