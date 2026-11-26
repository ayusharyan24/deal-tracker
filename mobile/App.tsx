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
  ScrollView,
  Modal,
  TextInput,
  Alert,
} from 'react-native';
import * as Notifications from 'expo-notifications';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

const BASE_URL = 'http://10.79.232.57:8000';

const CATEGORIES: Record<string, string[]> = {
  All: ['All'],
  Electronics: ['All', 'Mobiles', 'Laptops', 'Audio', 'Accessories', 'General'],
  Fashion: ['All', 'Men', 'Women', 'Footwear', 'Watches', 'General'],
  'Home Decor': ['All', 'Lighting', 'Furniture', 'Kitchen', 'General'],
};

type Product = {
  id: number;
  name: string;
  platform: string;
  category: string;
  subcategory: string;
  url: string;
  original_price: number;
  current_price: number;
  last_notified_price: number | null;
};

type SaleSeason = {
  id: number;
  name: string;
  platform: string;
  category: string;
  typical_month: string;
  avg_discount_percent: number;
  is_active: boolean;
};

type Advisory = {
  category: string;
  verdict: string;
  expected_discount: number;
  live_discount: number;
  best_sale: string;
  typical_month: string;
  advice: string;
  is_sale_live: boolean;
};

export default function App() {
  const [products, setProducts] = useState<Product[]>([]);
  const [seasons, setSeasons] = useState<SaleSeason[]>([]);
  const [advisory, setAdvisory] = useState<Advisory | null>(null);

  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [selectedSubcategory, setSelectedSubcategory] = useState<string>('All');
  const [discountedOnly, setDiscountedOnly] = useState<boolean>(false);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Add Product Modal state
  const [modalVisible, setModalVisible] = useState(false);
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newPrice, setNewPrice] = useState('');
  const [newCategory, setNewCategory] = useState('Electronics');
  const [newSubcategory, setNewSubcategory] = useState('General');
  const [saving, setSaving] = useState(false);

 // Setup Android notification channel & permission safely
  useEffect(() => {
    async function setupNotifications() {
      try {
        if (Platform.OS === 'android') {
          await Notifications.setNotificationChannelAsync('price-alerts', {
            name: 'Price & Offer Alerts',
            importance: Notifications.AndroidImportance.MAX,
          });
        }
        await Notifications.requestPermissionsAsync();
      } catch (e) {
        console.log('Notification setup skipped in Expo Go:', e);
      }
    }
    setupNotifications();
  }, []);
     

  // Zero-spam notification: only alert if price changed since last_notified_price
  const checkAndNotify = async (items: Product[]) => {
    for (const item of items) {
      const lastNotified = item.last_notified_price ?? item.original_price;
      if (item.current_price !== lastNotified) {
        const diff = item.current_price - item.original_price;
        const isDrop = diff < 0;
        const title = isDrop
          ? `📉 Price Dropped on ${item.platform}!`
          : `📈 Price Changed on ${item.platform}`;
        const body = `${item.name} is now ₹${item.current_price} (Original: ₹${item.original_price})`;

        await Notifications.scheduleNotificationAsync({
          content: { title, body, sound: true },
          trigger: null,
        });

        // Acknowledge notification in backend so it never fires twice for the same price
        fetch(`${BASE_URL}/products/${item.id}/ack-notification?price=${item.current_price}`, {
          method: 'POST',
        }).catch(() => {});
      }
    }
  };

  const fetchAllData = useCallback(async () => {
    try {
      setError(null);

      // Build product filter query
      const params = new URLSearchParams();
      if (selectedCategory !== 'All') params.append('category', selectedCategory);
      if (selectedSubcategory !== 'All') params.append('subcategory', selectedSubcategory);
      if (discountedOnly) params.append('discounted_only', 'true');

      const [prodRes, seasonRes] = await Promise.all([
        fetch(`${BASE_URL}/products?${params.toString()}`),
        fetch(`${BASE_URL}/seasons`),
      ]);

      const prodData: Product[] = await prodRes.json();
      const seasonData: SaleSeason[] = await seasonRes.json();

      setProducts(prodData);
      setSeasons(seasonData);
      checkAndNotify(prodData);

      // Fetch AI Advisory for the active category (default to Electronics on "All")
      const advCategory = selectedCategory === 'All' ? 'Electronics' : selectedCategory;
      const advRes = await fetch(`${BASE_URL}/advisory/${encodeURIComponent(advCategory)}`);
      const advData: Advisory = await advRes.json();
      setAdvisory(advData);
    } catch {
      setError('Could not connect to backend. Make sure FastAPI is running on port 8000.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [selectedCategory, selectedSubcategory, discountedOnly]);

  useEffect(() => {
    fetchAllData();
  }, [fetchAllData]);

  const onRefresh = () => {
    setRefreshing(true);
    fetchAllData();
  };

  const handleAddProduct = async () => {
    if (!newName.trim() || !newUrl.trim() || !newPrice.trim()) {
      Alert.alert('Missing Info', 'Please enter product name, link, and current price.');
      return;
    }

    const parsedPrice = parseFloat(newPrice);
    if (isNaN(parsedPrice) || parsedPrice <= 0) {
      Alert.alert('Invalid Price', 'Please enter a valid number for the price.');
      return;
    }

    try {
      setSaving(true);
      const res = await fetch(`${BASE_URL}/products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newName.trim(),
          url: newUrl.trim(),
          current_price: parsedPrice,
          category: newCategory,
          subcategory: newSubcategory,
        }),
      });

      if (!res.ok) throw new Error('Failed to save');

      setModalVisible(false);
      setNewName('');
      setNewUrl('');
      setNewPrice('');
      fetchAllData();
    } catch {
      Alert.alert('Error', 'Could not save product. Check backend connection.');
    } finally {
      setSaving(false);
    }
  };

  const activeSeasons = seasons.filter((s) => s.is_active);
  const subcategories = CATEGORIES[selectedCategory] || ['All'];

  const renderHeader = () => (
    <View>
      {/* Top Brand Header + Add Button */}
      <View style={styles.headerRow}>
        <View style={styles.brandGroup}>
          <View style={styles.logoCircle}>
            <Text style={styles.logoText}>DT</Text>
          </View>
          <View>
            <Text style={styles.headerTitle}>Deal Tracker</Text>
            <Text style={styles.headerSubtitle}>Smart Price Intelligence</Text>
          </View>
        </View>

        <TouchableOpacity style={styles.addButton} onPress={() => setModalVisible(true)}>
          <Text style={styles.addButtonText}>+ Add</Text>
        </TouchableOpacity>
      </View>

      {/* Live Offer Season Banner */}
      {activeSeasons.length > 0 && (
        <View style={styles.seasonBanner}>
          <Text style={styles.seasonTag}>🔥 LIVE OFFER SEASON</Text>
          <Text style={styles.seasonTitle}>
            {activeSeasons[0].name} on {activeSeasons[0].platform}
          </Text>
          <Text style={styles.seasonSub}>
            Up to ~{activeSeasons[0].avg_discount_percent}% off on {activeSeasons[0].category}
          </Text>
        </View>
      )}

      {/* Main Category Tabs */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabRow}>
        {Object.keys(CATEGORIES).map((cat) => {
          const active = selectedCategory === cat;
          return (
            <TouchableOpacity
              key={cat}
              style={[styles.tabPill, active && styles.tabPillActive]}
              onPress={() => {
                setSelectedCategory(cat);
                setSelectedSubcategory('All');
              }}
            >
              <Text style={[styles.tabText, active && styles.tabTextActive]}>{cat}</Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {/* Subcategory Tabs (shown when a specific category is selected) */}
      {selectedCategory !== 'All' && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.subTabRow}>
          {subcategories.map((sub) => {
            const active = selectedSubcategory === sub;
            return (
              <TouchableOpacity
                key={sub}
                style={[styles.subPill, active && styles.subPillActive]}
                onPress={() => setSelectedSubcategory(sub)}
              >
                <Text style={[styles.subText, active && styles.subTextActive]}>{sub}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      )}

      {/* Built-in AI Advisory Card */}
      {advisory && (
        <View
          style={[
            styles.advisoryCard,
            advisory.is_sale_live ? styles.advisoryLive : styles.advisoryWait,
          ]}
        >
          <View style={styles.advisoryTop}>
            <Text style={styles.advisoryLabel}>🤖 AI BUY ADVISOR ({advisory.category})</Text>
            <Text style={styles.advisoryVerdict}>{advisory.verdict}</Text>
          </View>
          <Text style={styles.advisoryText}>{advisory.advice}</Text>
          <Text style={styles.advisoryMeta}>
            Live Drop: {advisory.live_discount}%  •  Expected Peak: {advisory.expected_discount}% ({advisory.typical_month})
          </Text>
        </View>
      )}

      {/* Discounted Only Filter Toggle */}
      <View style={styles.filterRow}>
        <Text style={styles.sectionHeading}>Tracked Products ({products.length})</Text>
        <TouchableOpacity
          style={[styles.toggleChip, discountedOnly && styles.toggleChipActive]}
          onPress={() => setDiscountedOnly(!discountedOnly)}
        >
          <Text style={[styles.toggleText, discountedOnly && styles.toggleTextActive]}>
            {discountedOnly ? '✓ Discounts Only' : 'Show Discounts Only'}
          </Text>
        </TouchableOpacity>
      </View>

      {error && <Text style={styles.error}>{error}</Text>}
    </View>
  );

  return (
    <SafeAreaView style={styles.container}>
      {loading ? (
        <ActivityIndicator size="large" color="#38bdf8" style={{ marginTop: 80 }} />
      ) : (
        <FlatList
          data={products}
          keyExtractor={(item) => item.id.toString()}
          ListHeaderComponent={renderHeader}
          ListEmptyComponent={
            <Text style={styles.emptyText}>No products found in this section yet. Tap + Add!</Text>
          }
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#38bdf8" />
          }
          renderItem={({ item }) => {
            const diff = item.current_price - item.original_price;
            const isDrop = diff < 0;
            const isIncrease = diff > 0;
            const pct =
              item.original_price > 0
                ? Math.round((Math.abs(diff) / item.original_price) * 100)
                : 0;

            return (
              <View style={styles.card}>
                <View style={styles.topRow}>
                  <View style={styles.badgeGroup}>
                    <View style={styles.platformBadge}>
                      <Text style={styles.platformText}>{item.platform || 'Store'}</Text>
                    </View>
                    <Text style={styles.catTag}>
                      {item.category} • {item.subcategory}
                    </Text>
                  </View>

                  {isDrop && (
                    <Text style={styles.dropBadge}>
                      ▼ {pct}% (₹{Math.abs(diff).toFixed(0)} off)
                    </Text>
                  )}
                  {isIncrease && (
                    <Text style={styles.increaseBadge}>▲ +₹{diff.toFixed(0)}</Text>
                  )}
                  {diff === 0 && <Text style={styles.sameBadge}>● Same</Text>}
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
                  onPress={() =>
                    Linking.openURL(item.url).catch(() =>
                      Alert.alert('Error', 'Could not open store link.')
                    )
                  }
                >
                  <Text style={styles.linkButtonText}>Open on {item.platform || 'Store'} →</Text>
                </TouchableOpacity>
              </View>
            );
          }}
        />
      )}

      {/* + Add Product Modal */}
      <Modal visible={modalVisible} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>Track New Product</Text>
            <Text style={styles.modalSub}>
              Paste any Amazon, Flipkart, Myntra, Meesho, Ajio, or Croma link.
            </Text>

            <TextInput
              style={styles.input}
              placeholder="Product Name (e.g. Sony WH-1000XM5)"
              placeholderTextColor="#64748b"
              value={newName}
              onChangeText={setNewName}
            />
            <TextInput
              style={styles.input}
              placeholder="Paste Shopping Link (https://...)"
              placeholderTextColor="#64748b"
              value={newUrl}
              onChangeText={setNewUrl}
              autoCapitalize="none"
            />
            <TextInput
              style={styles.input}
              placeholder="Current Price in ₹ (locked as Original Price)"
              placeholderTextColor="#64748b"
              keyboardType="numeric"
              value={newPrice}
              onChangeText={setNewPrice}
            />

            {/* Category Picker inside Modal */}
            <Text style={styles.modalLabel}>Category</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 10 }}>
              {['Electronics', 'Fashion', 'Home Decor'].map((cat) => (
                <TouchableOpacity
                  key={cat}
                  style={[styles.tabPill, newCategory === cat && styles.tabPillActive]}
                  onPress={() => {
                    setNewCategory(cat);
                    setNewSubcategory('General');
                  }}
                >
                  <Text style={[styles.tabText, newCategory === cat && styles.tabTextActive]}>
                    {cat}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={styles.cancelBtn}
                onPress={() => setModalVisible(false)}
              >
                <Text style={styles.cancelBtnText}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.saveBtn}
                onPress={handleAddProduct}
                disabled={saving}
              >
                <Text style={styles.saveBtnText}>{saving ? 'Saving...' : 'Save & Track'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0f172a', paddingTop: 42, paddingHorizontal: 14 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  brandGroup: { flexDirection: 'row', alignItems: 'center' },
  logoCircle: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: '#38bdf8',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 10,
  },
  logoText: { color: '#0f172a', fontSize: 18, fontWeight: '900' },
  headerTitle: { fontSize: 22, fontWeight: '800', color: '#f8fafc' },
  headerSubtitle: { fontSize: 12, color: '#94a3b8' },
  addButton: { backgroundColor: '#38bdf8', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10 },
  addButtonText: { color: '#0f172a', fontWeight: '800', fontSize: 14 },

  seasonBanner: {
    backgroundColor: '#431407',
    borderColor: '#f97316',
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    marginBottom: 12,
  },
  seasonTag: { color: '#fb923c', fontSize: 11, fontWeight: '800', marginBottom: 2 },
  seasonTitle: { color: '#fff7ed', fontSize: 15, fontWeight: '800' },
  seasonSub: { color: '#fed7aa', fontSize: 12, marginTop: 2 },

  tabRow: { marginBottom: 8 },
  tabPill: {
    backgroundColor: '#1e293b',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    marginRight: 8,
    borderWidth: 1,
    borderColor: '#334155',
  },
  tabPillActive: { backgroundColor: '#38bdf8', borderColor: '#38bdf8' },
  tabText: { color: '#cbd5e1', fontWeight: '700', fontSize: 13 },
  tabTextActive: { color: '#0f172a' },

  subTabRow: { marginBottom: 10 },
  subPill: {
    backgroundColor: '#0f172a',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 14,
    marginRight: 6,
    borderWidth: 1,
    borderColor: '#334155',
  },
  subPillActive: { borderColor: '#38bdf8', backgroundColor: '#1e293b' },
  subText: { color: '#94a3b8', fontSize: 12, fontWeight: '600' },
  subTextActive: { color: '#38bdf8' },

  advisoryCard: { borderRadius: 14, padding: 12, marginBottom: 14, borderWidth: 1 },
  advisoryLive: { backgroundColor: '#052e16', borderColor: '#22c55e' },
  advisoryWait: { backgroundColor: '#172554', borderColor: '#3b82f6' },
  advisoryTop: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 },
  advisoryLabel: { color: '#94a3b8', fontSize: 11, fontWeight: '800' },
  advisoryVerdict: { color: '#f8fafc', fontSize: 12, fontWeight: '900' },
  advisoryText: { color: '#e2e8f0', fontSize: 13, lineHeight: 18 },
  advisoryMeta: { color: '#94a3b8', fontSize: 11, marginTop: 6, fontWeight: '600' },

  filterRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  sectionHeading: { color: '#f8fafc', fontSize: 15, fontWeight: '700' },
  toggleChip: {
    backgroundColor: '#1e293b',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#334155',
  },
  toggleChipActive: { backgroundColor: '#166534', borderColor: '#22c55e' },
  toggleText: { color: '#cbd5e1', fontSize: 12, fontWeight: '700' },
  toggleTextActive: { color: '#dcfce7' },

  card: {
    backgroundColor: '#1e293b',
    padding: 14,
    borderRadius: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#334155',
  },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  badgeGroup: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  platformBadge: { backgroundColor: '#334155', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  platformText: { color: '#e2e8f0', fontSize: 11, fontWeight: '800' },
  catTag: { color: '#94a3b8', fontSize: 11 },
  dropBadge: { color: '#4ade80', fontWeight: '800', fontSize: 12 },
  increaseBadge: { color: '#f87171', fontWeight: '800', fontSize: 12 },
  sameBadge: { color: '#94a3b8', fontWeight: '600', fontSize: 12 },
  title: { fontSize: 17, fontWeight: '700', color: '#ffffff', marginBottom: 12 },
  priceRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 12 },
  priceLabel: { fontSize: 11, color: '#94a3b8', marginBottom: 2 },
  currentPrice: { fontSize: 21, fontWeight: '800', color: '#38bdf8' },
  originalPrice: { fontSize: 15, fontWeight: '600', color: '#cbd5e1', textDecorationLine: 'line-through' },
  linkButton: { backgroundColor: '#38bdf8', paddingVertical: 10, borderRadius: 10, alignItems: 'center' },
  linkButtonText: { color: '#0f172a', fontWeight: '800', fontSize: 14 },
  emptyText: { color: '#94a3b8', textAlign: 'center', marginTop: 30, fontSize: 14 },
  error: { color: '#f87171', fontSize: 13, marginBottom: 10 },

  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.75)', justifyContent: 'center', padding: 18 },
  modalBox: { backgroundColor: '#1e293b', borderRadius: 18, padding: 18, borderWidth: 1, borderColor: '#334155' },
  modalTitle: { color: '#f8fafc', fontSize: 20, fontWeight: '800', marginBottom: 4 },
  modalSub: { color: '#94a3b8', fontSize: 12, marginBottom: 14 },
  modalLabel: { color: '#cbd5e1', fontSize: 12, fontWeight: '700', marginBottom: 6 },
  input: {
    backgroundColor: '#0f172a',
    color: '#f8fafc',
    borderRadius: 10,
    padding: 12,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#334155',
  },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 6 },
  cancelBtn: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10, backgroundColor: '#334155' },
  cancelBtnText: { color: '#e2e8f0', fontWeight: '700' },
  saveBtn: { paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10, backgroundColor: '#38bdf8' },
  saveBtnText: { color: '#0f172a', fontWeight: '800' },
});