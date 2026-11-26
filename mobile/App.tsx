import React, { useEffect, useState, useCallback } from 'react';
import {
  StyleSheet,
  Text,
  View,
  FlatList,
  SafeAreaView,
  ActivityIndicator,
  TouchableOpacity,
  Linking,
  RefreshControl,
  Platform,
} from 'react-native';
import * as Notifications from 'expo-notifications';

// Show pop-up banner even while the app is open
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

type Product = {
  id: number;
  name: string;
  platform: string;
  url: string;
  original_price: number;
  current_price: number;
};

const API_URL = 'http://10.79.232.57:8000/products';

export default function App() {
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Ask phone for notification permission & set up Android channel
  useEffect(() => {
    async function setupNotifications() {
      if (Platform.OS === 'android') {
        await Notifications.setNotificationChannelAsync('price-alerts', {
          name: 'Price Alerts',
          importance: Notifications.AndroidImportance.MAX,
        });
      }
      await Notifications.requestPermissionsAsync();
    }
    setupNotifications();
  }, []);

  // Trigger a pop-up notification on the phone
  const sendPriceAlert = async (item: Product) => {
    const diff = item.current_price - item.original_price;
    if (diff === 0) return;

    const isDrop = diff < 0;
    const title = isDrop
      ? `📉 Price Dropped on ${item.platform || 'Store'}!`
      : `📈 Price Increased on ${item.platform || 'Store'}`;
    const body = `${item.name} is now ₹${item.current_price} (was ₹${item.original_price})`;

    await Notifications.scheduleNotificationAsync({
      content: { title, body, sound: true },
      trigger: null,
    });
  };

  const fetchProducts = useCallback(async () => {
    try {
      setError(null);
      const res = await fetch(API_URL);
      const data: Product[] = await res.json();
      setProducts(data);

      data.forEach((item) => {
        if (item.current_price !== item.original_price) {
          sendPriceAlert(item);
        }
      });
    } catch {
      setError('Could not connect to backend. Check Wi-Fi and IP address.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchProducts();
  }, [fetchProducts]);

  const onRefresh = () => {
    setRefreshing(true);
    fetchProducts();
  };

  const openProductLink = (url: string) => {
    Linking.openURL(url).catch(() => {
      alert('Could not open product link.');
    });
  };

  return (
    <SafeAreaView style={styles.container}>
      {/* App Header & Brand Logo */}
      <View style={styles.headerRow}>
        <View style={styles.logoCircle}>
          <Text style={styles.logoText}>DT</Text>
        </View>
        <View>
          <Text style={styles.headerTitle}>Deal Tracker</Text>
          <Text style={styles.headerSubtitle}>Real-Time Price Monitor</Text>
        </View>
      </View>

      {loading && <ActivityIndicator size="large" color="#38bdf8" style={{ marginTop: 40 }} />}
      {error && <Text style={styles.error}>{error}</Text>}

      <FlatList
        data={products}
        keyExtractor={(item) => item.id.toString()}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#38bdf8" />
        }
        renderItem={({ item }) => {
          const diff = item.current_price - item.original_price;
          const isDrop = diff < 0;
          const isIncrease = diff > 0;

          return (
            <View style={styles.card}>
              <View style={styles.topRow}>
                <View style={styles.platformBadge}>
                  <Text style={styles.platformText}>{item.platform || 'Store'}</Text>
                </View>

                {isDrop && (
                  <Text style={styles.dropBadge}>▼ Dropped by ₹{Math.abs(diff).toFixed(0)}</Text>
                )}
                {isIncrease && (
                  <Text style={styles.increaseBadge}>▲ Up by ₹{diff.toFixed(0)}</Text>
                )}
                {diff === 0 && <Text style={styles.sameBadge}>● No Change</Text>}
              </View>

              <Text style={styles.title}>{item.name}</Text>

              <View style={styles.priceRow}>
                <View>
                  <Text style={styles.priceLabel}>Real-Time Price</Text>
                  <Text style={styles.currentPrice}>₹{item.current_price}</Text>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={styles.priceLabel}>Original Price</Text>
                  <Text style={styles.originalPrice}>₹{item.original_price}</Text>
                </View>
              </View>

              <TouchableOpacity
                style={styles.linkButton}
                onPress={() => openProductLink(item.url)}
              >
                <Text style={styles.linkButtonText}>Open on {item.platform || 'Store'} →</Text>
              </TouchableOpacity>
            </View>
          );
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0f172a', paddingTop: 48, paddingHorizontal: 16 },
  headerRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 20 },
  logoCircle: {
    width: 48,
    height: 48,
    borderRadius: 14,
    backgroundColor: '#38bdf8',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  logoText: { color: '#0f172a', fontSize: 20, fontWeight: '900' },
  headerTitle: { fontSize: 24, fontWeight: '800', color: '#f8fafc' },
  headerSubtitle: { fontSize: 13, color: '#94a3b8' },
  card: {
    backgroundColor: '#1e293b',
    padding: 16,
    borderRadius: 16,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#334155',
  },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  platformBadge: { backgroundColor: '#334155', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 },
  platformText: { color: '#e2e8f0', fontSize: 12, fontWeight: '700' },
  dropBadge: { color: '#4ade80', fontWeight: '700', fontSize: 13 },
  increaseBadge: { color: '#f87171', fontWeight: '700', fontSize: 13 },
  sameBadge: { color: '#94a3b8', fontWeight: '600', fontSize: 12 },
  title: { fontSize: 18, fontWeight: '700', color: '#ffffff', marginBottom: 14 },
  priceRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 14 },
  priceLabel: { fontSize: 12, color: '#94a3b8', marginBottom: 2 },
  currentPrice: { fontSize: 22, fontWeight: '800', color: '#38bdf8' },
  originalPrice: { fontSize: 16, fontWeight: '600', color: '#cbd5e1', textDecorationLine: 'line-through' },
  linkButton: {
    backgroundColor: '#38bdf8',
    paddingVertical: 11,
    borderRadius: 10,
    alignItems: 'center',
  },
  linkButtonText: { color: '#0f172a', fontWeight: '800', fontSize: 14 },
  error: { color: '#f87171', fontSize: 14, marginBottom: 12 },
});