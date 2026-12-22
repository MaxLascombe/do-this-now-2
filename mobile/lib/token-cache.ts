import { createResilientTokenCache } from '@dtn/shared/token-cache'
import * as SecureStore from 'expo-secure-store'
import { Platform } from 'react-native'

// AFTER_FIRST_UNLOCK, as Clerk's own Expo token cache uses: the item stays
// readable while the phone is locked. The default (WHEN_UNLOCKED) makes
// every read throw while locked — and iOS runs this app's JS while locked
// (a Live Activity started by push, or the server's silent refresh push,
// launches or wakes it in the background). Each such read used to look like
// "no session", which signed the app out.
const options: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
}

const secureStore = createResilientTokenCache({
  get: (key) => SecureStore.getItemAsync(key, options),
  set: (key, value) => SecureStore.setItemAsync(key, value, options),
  remove: (key) => SecureStore.deleteItemAsync(key, options),
})

// Stores the Clerk client token in the device keychain (iOS) / encrypted
// shared prefs (Android). No-op on web, where Clerk uses its own storage.
export const tokenCache =
  Platform.OS === 'web'
    ? {
        getToken: async (_key: string) => null,
        saveToken: async (_key: string, _value: string) => {},
      }
    : secureStore
