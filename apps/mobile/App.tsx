import { Text } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { NavigationContainer, DefaultTheme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider, useAuth } from './src/auth';
import { C, Loading } from './src/ui';
import { LoginScreen } from './src/screens/LoginScreen';
import { HomeScreen } from './src/screens/HomeScreen';
import { BatchScreen, SkuScreen, StockScreen } from './src/screens/StockScreens';
import { ScanScreen } from './src/screens/ScanScreen';
import { StoreScreen, StoresScreen } from './src/screens/StoreScreens';
import { AccountScreen } from './src/screens/AccountScreen';
import { BuildOrderScreen, OrderScreen, OrdersScreen, PickStoreScreen } from './src/screens/OrderScreens';

const Stack = createNativeStackNavigator();
const Tabs = createBottomTabNavigator();

const bar = {
  headerStyle: { backgroundColor: C.bar },
  headerTintColor: C.gold,
  headerTitleStyle: { fontWeight: '700' as const },
};

const theme = { ...DefaultTheme, colors: { ...DefaultTheme.colors, background: C.bg, primary: C.ink } };

// Simple text glyphs keep the app free of icon-font dependencies.
const icon = (glyph: string) => ({ color }: { color: string }) => <Text style={{ color, fontSize: 18 }}>{glyph}</Text>;

function MainTabs() {
  const { can } = useAuth();
  return (
    <Tabs.Navigator screenOptions={{ ...bar, tabBarActiveTintColor: '#000', tabBarActiveBackgroundColor: C.yellow,
      tabBarStyle: { height: 62 }, tabBarLabelStyle: { fontSize: 12, fontWeight: '600' } }}>
      <Tabs.Screen name="Home" component={HomeScreen} options={{ title: 'VelMurugan', tabBarLabel: 'Home', tabBarIcon: icon('⌂') }} />
      {can('orders.create') && <Tabs.Screen name="Orders" component={OrdersScreen} options={{ title: 'My orders', tabBarLabel: 'Orders', tabBarIcon: icon('✎') }} />}
      {can('stock.view') && <Tabs.Screen name="Stock" component={StockScreen} options={{ tabBarIcon: icon('▤') }} />}
      {can('stock.view') && <Tabs.Screen name="Scan" component={ScanScreen} options={{ title: 'Scan barcode', tabBarLabel: 'Scan', tabBarIcon: icon('▥') }} />}
      {can('stores.view') && <Tabs.Screen name="Stores" component={StoresScreen} options={{ tabBarIcon: icon('⌖') }} />}
      <Tabs.Screen name="Account" component={AccountScreen} options={{ tabBarIcon: icon('☺') }} />
    </Tabs.Navigator>
  );
}

function Root() {
  const { me, ready } = useAuth();
  if (!ready) return <Loading />;
  return (
    <Stack.Navigator screenOptions={bar}>
      {!me ? (
        <Stack.Screen name="Login" component={LoginScreen} options={{ headerShown: false }} />
      ) : (
        <>
          <Stack.Screen name="Main" component={MainTabs} options={{ headerShown: false }} />
          <Stack.Screen name="Sku" component={SkuScreen} options={({ route }: any) => ({ title: route.params.title })} />
          <Stack.Screen name="Batch" component={BatchScreen} options={({ route }: any) => ({ title: `Batch ${route.params.title}` })} />
          <Stack.Screen name="Store" component={StoreScreen} options={({ route }: any) => ({ title: route.params.title })} />
          <Stack.Screen name="PickStore" component={PickStoreScreen} options={{ title: 'New order: choose store' }} />
          <Stack.Screen name="BuildOrder" component={BuildOrderScreen} options={({ route }: any) => ({ title: route.params.title })} />
          <Stack.Screen name="Order" component={OrderScreen} options={({ route }: any) => ({ title: route.params.title })} />
        </>
      )}
    </Stack.Navigator>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <NavigationContainer theme={theme}>
          <StatusBar style="light" />
          <Root />
        </NavigationContainer>
      </AuthProvider>
    </SafeAreaProvider>
  );
}
