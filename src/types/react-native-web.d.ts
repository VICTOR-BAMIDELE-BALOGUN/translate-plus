// react-native-web ships no types; only what the call page uses.
declare module 'react-native-web' {
  export function unstable_createElement(type: string, props?: any, ...children: any[]): any;
}
