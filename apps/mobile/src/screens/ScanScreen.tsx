import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useIsFocused, useNavigation } from '@react-navigation/native';
import { api, qs } from '../api';
import { Button, C, ErrorText, Input, s } from '../ui';

/** Scan a box label (Code 128) to see its batch; typing the number works too (emulator, damaged labels). */
export function ScanScreen() {
  const nav = useNavigation<any>();
  const focused = useIsFocused();
  const [permission, requestPermission] = useCameraPermissions();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  const lookup = async (barcode: string) => {
    if (busy.current || !barcode.trim()) return;
    busy.current = true;
    setError(null);
    try {
      const b = await api(`/batches/lookup${qs({ barcode: barcode.trim() })}`);
      setCode('');
      nav.navigate('Batch', { id: b.id, title: b.barcode });
    } catch (e: any) {
      setError(e.message);
    } finally {
      setTimeout(() => { busy.current = false; }, 1500);   // avoid re-reading the same label instantly
    }
  };

  return (
    <View style={s.screen}>
      <View style={{ height: 300, backgroundColor: '#000', alignItems: 'center', justifyContent: 'center' }}>
        {!permission ? null : !permission.granted ? (
          <View style={{ padding: 20, alignItems: 'center', gap: 12 }}>
            <Text style={{ color: C.gold, textAlign: 'center' }}>Allow camera access to scan box labels.</Text>
            <Button title="Allow camera" onPress={requestPermission} />
          </View>
        ) : focused ? (
          <CameraView style={{ width: '100%', height: '100%' }} facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['code128', 'ean13', 'ean8', 'code39'] }}
            onBarcodeScanned={({ data }) => lookup(data)} />
        ) : null}
      </View>
      <View style={s.pad}>
        <Text style={[s.sub, { marginBottom: 10 }]}>Point the camera at a box label, or type the barcode number.</Text>
        <ErrorText error={error} />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Input style={{ flex: 1 }} placeholder="Barcode e.g. 1000001" value={code} onChangeText={(t) => setCode(t.replace(/\D/g, ''))}
            keyboardType="number-pad" onSubmitEditing={() => lookup(code)} />
          <Button title="Find" onPress={() => lookup(code)} disabled={!code} />
        </View>
      </View>
    </View>
  );
}
