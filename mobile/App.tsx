import React, { useEffect, useState, useCallback } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  FlatList,
  SafeAreaView,
  Modal,
  Alert,
  ActivityIndicator,
  ScrollView,
  Linking,
  StatusBar,
  RefreshControl,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';

// ⚠️ PASTE YOUR EXACT LAPTOP IP / BACKEND URL HERE:
const BASE_URL = 'https://deal-tracker-zeta-two.vercel.app/';

const USER_STORAGE_KEY = '@deal_tracker_user';

const CATEGORIES = [
  'All',
  'Electronics',
  'Fashion',
  'Home',
  'Beauty',
  'Sports',
  'General',
];

interface UserProfile {
  id: string;
  name: string;
  phone: string;
}

interface Product {
  id: number;
  name: string;
  url: string;
  platform?: string;
  category?: string;
  subcategory?: string;
  current_price?: number;
  original_price?: number;
  user_id?: string;
}

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

export default function App() {
  // User / Onboarding State
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [nameInput, setNameInput] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);

  // Main App State
  const [activeTab, setActiveTab] = useState<'home' | 'deals' | 'account'>('home');
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [checkingPrices, setCheckingPrices] = useState(false);

  // Add Product Modal State
  const [modalVisible, setModalVisible] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualPrice, setManualPrice] = useState('');
  const [manualCategory, setManualCategory] = useState('Electronics');
  const [saving, setSaving] = useState(false);

  // 1. Load saved user on startup
  useEffect(() => {
    const loadUser = async () => {
      try {
        const saved = await AsyncStorage.getItem(USER_STORAGE_KEY);
        if (saved) {
          setUser(JSON.parse(saved));
        }
      } catch (e) {
        console.log('Failed to load user:', e);
      } finally {
        setAuthLoading(false);
      }
    };
    loadUser();
  }, []);

  // 2. Register Push Token & Fetch Products when user logs in
  const registerPushToken = async () => {
    try {
      const { status: existingStatus } = await Notifications.getPermissionsAsync();
      let finalStatus = existingStatus;
      if (existingStatus !== 'granted') {
        const { status } = await Notifications.requestPermissionsAsync();
        finalStatus = status;
      }
      if (finalStatus !== 'granted') return;

      const tokenData = await Notifications.getExpoPushTokenAsync();
      await fetch(`${BASE_URL}/register-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: tokenData.data }),
      });
    } catch (err) {
      console.log('Push token registration skipped:', err);
    }
  };

  const fetchProducts = useCallback(async (userId: string) => {
    try {
      setLoading(true);
      const res = await fetch(`${BASE_URL}/products?user_id=${userId}`);
      const data = await res.json();
      if (Array.isArray(data)) {
        setProducts(data);
      }
    } catch {
      Alert.alert('Connection Error', 'Could not reach the Deal Tracker server.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (user?.id) {
      fetchProducts(user.id);
      registerPushToken();
    }
  }, [user, fetchProducts]);

  // 3. Login / Register Handler
  const handleLogin = async () => {
    if (!nameInput.trim() || phoneInput.trim().length < 8) {
      Alert.alert('Missing Details', 'Please enter your name and a valid phone number.');
      return;
    }
    try {
      setLoggingIn(true);
      const res = await fetch(`${BASE_URL}/users/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: nameInput.trim(),
          phone: phoneInput.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        Alert.alert('Sign In Failed', data.detail || 'Could not create account.');
        return;
      }
      await AsyncStorage.setItem(USER_STORAGE_KEY, JSON.stringify(data));
      setUser(data);
   } catch (err: any) {
  Alert.alert('Connection Debug', `URL: ${BASE_URL}\nError: ${err?.message || String(err)}`);
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    await AsyncStorage.removeItem(USER_STORAGE_KEY);
    setUser(null);
    setProducts([]);
    setNameInput('');
    setPhoneInput('');
    setActiveTab('home');
  };

  // 4. Add Product Handler
  const handleAddProduct = async () => {
    if (!urlInput.trim() || !user) {
      Alert.alert('URL Required', 'Paste an Amazon, Flipkart, or shopping link.');
      return;
    }
    try {
      setSaving(true);
      const payload: Record<string, unknown> = {
        url: urlInput.trim(),
        category: manualCategory,
        user_id: user.id,
      };
      if (manualName.trim()) payload.name = manualName.trim();
      if (manualPrice.trim()) payload.current_price = parseFloat(manualPrice);

      const res = await fetch(`${BASE_URL}/products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        Alert.alert('Could Not Track', data.detail || 'Try entering name & price manually.');
        return;
      }
      setModalVisible(false);
      setUrlInput('');
      setManualName('');
      setManualPrice('');
      fetchProducts(user.id);
    } catch {
      Alert.alert('Error', 'Could not save product.');
    } finally {
      setSaving(false);
    }
  };

  // 5. Manual Price Scan Handler
  const handleCheckPrices = async () => {
    if (!user) return;
    try {
      setCheckingPrices(true);
      const res = await fetch(`${BASE_URL}/products/check-prices`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        Alert.alert('Scan Failed', data.detail || 'Could not check prices.');
        return;
      }
      await fetchProducts(user.id);
      Alert.alert(
        'Price Scan Complete',
        `Checked ${data.checked} items • ${data.updated} updated • ${data.drops} price drops`
      );
    } catch {
      Alert.alert('Error', 'Could not connect to backend.');
    } finally {
      setCheckingPrices(false);
    }
  };

  // Filter products for Home / Deals
  const filteredProducts = products.filter((p) => {
    const matchesSearch =
      !searchQuery.trim() ||
      (p.name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
      (p.platform || '').toLowerCase().includes(searchQuery.toLowerCase());
    const matchesCategory =
      selectedCategory === 'All' || (p.category || 'General') === selectedCategory;
    const isDiscounted =
      (p.original_price || 0) > (p.current_price || 0) && (p.current_price || 0) > 0;
    const matchesTab = activeTab === 'deals' ? isDiscounted : true;
    return matchesSearch && matchesCategory && matchesTab;
  });

  // Loading Splash
  if (authLoading) {
    return (
      <View style={styles.centerScreen}>
        <ActivityIndicator size="large" color="#FF9900" />
      </View>
    );
  }

  // ==================== ONBOARDING / LOGIN SCREEN ====================
  if (!user) {
    return (
      <SafeAreaView style={styles.authContainer}>
        <StatusBar barStyle="light-content" />
        <View style={styles.authCard}>
          <Text style={styles.authBrand}>
            deal<Text style={{ color: '#FF9900' }}>tracker</Text>
          </Text>
          <Text style={styles.authTagline}>
            Your private AI price monitor. Track deals & get instant drop alerts.
          </Text>

          <Text style={styles.inputLabel}>Your Name</Text>
          <TextInput
            style={styles.authInput}
            placeholder="e.g. Ayush Aryan"
            placeholderTextColor="#71717A"
            value={nameInput}
            onChangeText={setNameInput}
          />

          <Text style={styles.inputLabel}>Phone Number</Text>
          <TextInput
            style={styles.authInput}
            placeholder="e.g. 9876543210"
            placeholderTextColor="#71717A"
            keyboardType="phone-pad"
            value={phoneInput}
            onChangeText={setPhoneInput}
          />

          <TouchableOpacity
            style={styles.amazonPrimaryBtn}
            onPress={handleLogin}
            disabled={loggingIn}
          >
            {loggingIn ? (
              <ActivityIndicator color="#0F1111" />
            ) : (
              <Text style={styles.amazonPrimaryBtnText}>Continue to Deal Tracker</Text>
            )}
          </TouchableOpacity>

          <Text style={styles.authFooter}>
            Your tracked products are strictly private to your phone number.
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  // ==================== PRODUCT CARD (AMAZON DARK STYLE) ====================
  const renderProductCard = ({ item }: { item: Product }) => {
    const curr = item.current_price || 0;
    const orig = item.original_price || curr;
    const discountPct = orig > curr && orig > 0 ? Math.round(((orig - curr) / orig) * 100) : 0;

    return (
      <View style={styles.productCard}>
        <View style={styles.cardTopRow}>
          <View style={styles.platformBadge}>
            <Text style={styles.platformBadgeText}>
              {(item.platform || 'STORE').toUpperCase()}
            </Text>
          </View>
          {discountPct > 0 && (
            <View style={styles.dealBadge}>
              <Text style={styles.dealBadgeText}>{discountPct}% OFF</Text>
            </View>
          )}
        </View>

        <Text style={styles.productTitle} numberOfLines={2}>
          {item.name || 'Tracked Product'}
        </Text>

        <View style={styles.priceRow}>
          <Text style={styles.currencySymbol}>₹</Text>
          <Text style={styles.currentPrice}>
            {curr > 0 ? curr.toLocaleString('en-IN') : '—'}
          </Text>
          {orig > curr && (
            <Text style={styles.mrpText}>M.R.P: ₹{orig.toLocaleString('en-IN')}</Text>
          )}
        </View>

        <Text style={styles.autoMonitorSub}>
          ✓ Auto-checking price every 30 mins
        </Text>

        <TouchableOpacity
          style={styles.viewDealBtn}
          onPress={() => item.url && Linking.openURL(item.url)}
        >
          <Text style={styles.viewDealBtnText}>Open Store Page</Text>
        </TouchableOpacity>
      </View>
    );
  };

  // ==================== MAIN APP UI ====================
  return (
    <SafeAreaView style={styles.container}>
       <StatusBar barStyle="light-content" />

      {/* Amazon-Style Top Header + Search Bar */}
      <View style={styles.topHeader}>
        <View style={styles.topBrandRow}>
          <Text style={styles.headerBrand}>
            deal<Text style={{ color: '#FF9900' }}>tracker</Text>
          </Text>
          <Text style={styles.greetingText}>Hi, {user.name.split(' ')[0]}</Text>
        </View>

        {activeTab !== 'account' && (
          <View style={styles.searchBar}>
            <Text style={styles.searchIcon}>🔍</Text>
            <TextInput
              style={styles.searchInput}
              placeholder="Search your tracked products..."
              placeholderTextColor="#9CA3AF"
              value={searchQuery}
              onChangeText={setSearchQuery}
            />
          </View>
        )}
      </View>

      {/* ACCOUNT TAB */}
      {activeTab === 'account' ? (
        <ScrollView contentContainerStyle={styles.accountContainer}>
          <View style={styles.profileCard}>
            <View style={styles.avatarCircle}>
              <Text style={styles.avatarText}>{user.name.charAt(0).toUpperCase()}</Text>
            </View>
            <View>
              <Text style={styles.profileName}>{user.name}</Text>
              <Text style={styles.profilePhone}>{user.phone}</Text>
            </View>
          </View>

          <View style={styles.statsCard}>
            <Text style={styles.statsTitle}>🤖 Background AI Monitor</Text>
            <Text style={styles.statsSub}>
              Active • Tracking {products.length} private products every 30 minutes.
            </Text>
            <TouchableOpacity
              style={[styles.amazonPrimaryBtn, { marginTop: 14 }]}
              onPress={handleCheckPrices}
              disabled={checkingPrices}
            >
              <Text style={styles.amazonPrimaryBtnText}>
                {checkingPrices ? 'Scanning Live Prices...' : '🔄 Run Instant Price Scan'}
              </Text>
            </TouchableOpacity>
          </View>

          <TouchableOpacity style={styles.logoutBtn} onPress={handleLogout}>
            <Text style={styles.logoutBtnText}>Sign Out / Switch Account</Text>
          </TouchableOpacity>
        </ScrollView>
      ) : (
        /* HOME & DEALS TABS */
        <FlatList
          data={filteredProducts}
          keyExtractor={(item) => String(item.id)}
          renderItem={renderProductCard}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                fetchProducts(user.id);
              }}
              tintColor="#FF9900"
            />
          }
          ListHeaderComponent={
            <View>
              {/* Horizontal Category Strip */}
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.categoryStrip}
              >
                {CATEGORIES.map((cat) => {
                  const active = selectedCategory === cat;
                  return (
                    <TouchableOpacity
                      key={cat}
                      style={[styles.catPill, active && styles.catPillActive]}
                      onPress={() => setSelectedCategory(cat)}
                    >
                      <Text style={[styles.catPillText, active && styles.catPillTextActive]}>
                        {cat}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              {/* Hero Deal Banner */}
              <View style={styles.heroBanner}>
                <Text style={styles.heroTag}>LIVE PRICE WATCH</Text>
                <Text style={styles.heroTitle}>
                  {activeTab === 'deals'
                    ? 'Active Price Drops'
                    : `Tracking ${products.length} Items`}
                </Text>
                <Text style={styles.heroSub}>
                  We scan prices in the background and alert you the moment they drop.
                </Text>
              </View>
            </View>
          }
          ListEmptyComponent={
            loading ? (
              <ActivityIndicator size="large" color="#FF9900" style={{ marginTop: 40 }} />
            ) : (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyTitle}>No products tracked yet</Text>
                <Text style={styles.emptySub}>
                  Tap "+ Track" below to paste an Amazon or Flipkart link.
                </Text>
              </View>
            )
          }
        />
      )}

      {/* Amazon-Style Bottom Navigation Bar */}
      <View style={styles.bottomNav}>
        <TouchableOpacity style={styles.navItem} onPress={() => setActiveTab('home')}>
          <Text style={[styles.navIcon, activeTab === 'home' && styles.navActive]}>🏠</Text>
          <Text style={[styles.navLabel, activeTab === 'home' && styles.navActive]}>Home</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.navItem} onPress={() => setActiveTab('deals')}>
          <Text style={[styles.navIcon, activeTab === 'deals' && styles.navActive]}>🔥</Text>
          <Text style={[styles.navLabel, activeTab === 'deals' && styles.navActive]}>Deals</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.navAddBtn} onPress={() => setModalVisible(true)}>
          <Text style={styles.navAddBtnText}>+ Track</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.navItem} onPress={() => setActiveTab('account')}>
          <Text style={[styles.navIcon, activeTab === 'account' && styles.navActive]}>👤</Text>
          <Text style={[styles.navLabel, activeTab === 'account' && styles.navActive]}>
            Account
          </Text>
        </TouchableOpacity>
      </View>

      {/* ADD PRODUCT MODAL */}
      <Modal visible={modalVisible} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Track a New Product</Text>

            <Text style={styles.inputLabel}>Product Link *</Text>
            <TextInput
              style={styles.authInput}
              placeholder="Paste Amazon / Flipkart URL"
              placeholderTextColor="#71717A"
              value={urlInput}
              onChangeText={setUrlInput}
              autoCapitalize="none"
            />

            <Text style={styles.inputLabel}>Product Name (Optional fallback)</Text>
            <TextInput
              style={styles.authInput}
              placeholder="e.g. Sony WH-1000XM5"
              placeholderTextColor="#71717A"
              value={manualName}
              onChangeText={setManualName}
            />

            <Text style={styles.inputLabel}>Current Price ₹ (Optional fallback)</Text>
            <TextInput
              style={styles.authInput}
              placeholder="e.g. 24999"
              placeholderTextColor="#71717A"
              keyboardType="numeric"
              value={manualPrice}
              onChangeText={setManualPrice}
            />

            <View style={styles.modalBtnRow}>
              <TouchableOpacity
                style={styles.cancelBtn}
                onPress={() => setModalVisible(false)}
              >
                <Text style={styles.cancelBtnText}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.amazonPrimaryBtn, { flex: 1 }]}
                onPress={handleAddProduct}
                disabled={saving}
              >
                {saving ? (
                  <ActivityIndicator color="#0F1111" />
                ) : (
                  <Text style={styles.amazonPrimaryBtnText}>Start Tracking</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0F1111' },
  centerScreen: {
    flex: 1,
    backgroundColor: '#0F1111',
    alignItems: 'center',
    justifyContent: 'center',
  },

  // Onboarding / Auth
  authContainer: {
    flex: 1,
    backgroundColor: '#0F1111',
    justifyContent: 'center',
    padding: 20,
  },
  authCard: {
    backgroundColor: '#161B22',
    borderRadius: 14,
    padding: 22,
    borderWidth: 1,
    borderColor: '#262C36',
  },
  authBrand: {
    fontSize: 30,
    fontWeight: '800',
    color: '#FFFFFF',
    textAlign: 'center',
    marginBottom: 6,
  },
  authTagline: {
    color: '#9CA3AF',
    textAlign: 'center',
    fontSize: 13,
    marginBottom: 22,
  },
  inputLabel: {
    color: '#D1D5DB',
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 6,
    marginTop: 10,
  },
  authInput: {
    backgroundColor: '#0F1111',
    borderWidth: 1,
    borderColor: '#374151',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 11,
    color: '#FFFFFF',
    fontSize: 14,
  },
  amazonPrimaryBtn: {
    backgroundColor: '#FFD814',
    paddingVertical: 13,
    borderRadius: 8,
    alignItems: 'center',
    marginTop: 18,
  },
  amazonPrimaryBtnText: {
    color: '#0F1111',
    fontWeight: '700',
    fontSize: 15,
  },
  authFooter: {
    color: '#6B7280',
    fontSize: 11,
    textAlign: 'center',
    marginTop: 14,
  },

  // Top Header
  topHeader: {
    backgroundColor: '#131921',
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#232F3E',
  },
  topBrandRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  headerBrand: { fontSize: 22, fontWeight: '800', color: '#FFFFFF' },
  greetingText: { color: '#D1D5DB', fontSize: 13, fontWeight: '600' },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1F2937',
    borderRadius: 8,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: '#374151',
  },
  searchIcon: { fontSize: 15, marginRight: 8 },
  searchInput: { flex: 1, color: '#FFFFFF', paddingVertical: 9, fontSize: 14 },

  // Categories & Hero
  categoryStrip: { paddingVertical: 12, gap: 8 },
  catPill: {
    backgroundColor: '#1B222C',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#2D3748',
    marginRight: 8,
  },
  catPillActive: { backgroundColor: '#FF9900', borderColor: '#FF9900' },
  catPillText: { color: '#D1D5DB', fontSize: 13, fontWeight: '600' },
  catPillTextActive: { color: '#0F1111', fontWeight: '700' },

  heroBanner: {
    backgroundColor: '#1A222D',
    borderRadius: 10,
    padding: 14,
    marginBottom: 14,
    borderLeftWidth: 4,
    borderLeftColor: '#FF9900',
  },
  heroTag: { color: '#FF9900', fontSize: 11, fontWeight: '800', letterSpacing: 0.8 },
  heroTitle: { color: '#FFFFFF', fontSize: 18, fontWeight: '800', marginTop: 2 },
  heroSub: { color: '#9CA3AF', fontSize: 12, marginTop: 4 },

  // Product Cards
  listContent: { paddingHorizontal: 14, paddingBottom: 90 },
  productCard: {
    backgroundColor: '#161B22',
    borderRadius: 10,
    padding: 14,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#262C36',
  },
  cardTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  platformBadge: {
    backgroundColor: '#232F3E',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 4,
  },
  platformBadgeText: { color: '#93C5FD', fontSize: 10, fontWeight: '700' },
  dealBadge: {
    backgroundColor: '#CC0C39',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 4,
  },
  dealBadgeText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' },
  productTitle: {
    color: '#F3F4F6',
    fontSize: 15,
    fontWeight: '600',
    lineHeight: 20,
    marginBottom: 8,
  },
  priceRow: { flexDirection: 'row', alignItems: 'baseline', marginBottom: 4 },
  currencySymbol: { color: '#FFFFFF', fontSize: 14, fontWeight: '700', marginRight: 2 },
  currentPrice: { color: '#FFFFFF', fontSize: 22, fontWeight: '800', marginRight: 10 },
  mrpText: {
    color: '#9CA3AF',
    fontSize: 12,
    textDecorationLine: 'line-through',
  },
  autoMonitorSub: { color: '#34D399', fontSize: 11, marginBottom: 12 },
  viewDealBtn: {
    backgroundColor: '#FFD814',
    paddingVertical: 9,
    borderRadius: 20,
    alignItems: 'center',
  },
  viewDealBtnText: { color: '#0F1111', fontWeight: '700', fontSize: 13 },

  // Account Tab
  accountContainer: { padding: 16, paddingBottom: 100 },
  profileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#161B22',
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#262C36',
    marginBottom: 14,
  },
  avatarCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#FF9900',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 14,
  },
  avatarText: { color: '#0F1111', fontSize: 20, fontWeight: '800' },
  profileName: { color: '#FFFFFF', fontSize: 18, fontWeight: '700' },
  profilePhone: { color: '#9CA3AF', fontSize: 13, marginTop: 2 },
  statsCard: {
    backgroundColor: '#161B22',
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#262C36',
    marginBottom: 16,
  },
  statsTitle: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  statsSub: { color: '#9CA3AF', fontSize: 13, marginTop: 4 },
  logoutBtn: {
    backgroundColor: '#1F2937',
    paddingVertical: 13,
    borderRadius: 8,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#374151',
  },
  logoutBtnText: { color: '#F87171', fontWeight: '700', fontSize: 14 },

  // Bottom Nav
  bottomNav: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    backgroundColor: '#131921',
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: '#232F3E',
  },
  navItem: { alignItems: 'center' },
  navIcon: { fontSize: 18, opacity: 0.65 },
  navLabel: { color: '#9CA3AF', fontSize: 11, marginTop: 2 },
  navActive: { color: '#FF9900', opacity: 1, fontWeight: '700' },
  navAddBtn: {
    backgroundColor: '#FF9900',
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: 20,
  },
  navAddBtnText: { color: '#0F1111', fontWeight: '800', fontSize: 13 },

  // Empty & Modal
  emptyBox: { alignItems: 'center', marginTop: 50, paddingHorizontal: 20 },
  emptyTitle: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  emptySub: { color: '#9CA3AF', fontSize: 13, textAlign: 'center', marginTop: 6 },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    justifyContent: 'flex-end',
  },
  modalCard: {
    backgroundColor: '#161B22',
    padding: 20,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderTopWidth: 1,
    borderColor: '#374151',
  },
  modalTitle: { color: '#FFFFFF', fontSize: 18, fontWeight: '800', marginBottom: 8 },
  modalBtnRow: { flexDirection: 'row', gap: 10, alignItems: 'center', marginTop: 6 },
  cancelBtn: {
    paddingVertical: 13,
    paddingHorizontal: 18,
    borderRadius: 8,
    backgroundColor: '#262C36',
    marginTop: 18,
  },
  cancelBtnText: { color: '#D1D5DB', fontWeight: '600' },
});