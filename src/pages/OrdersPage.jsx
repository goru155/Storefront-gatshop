import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { onAuthStateChanged } from 'firebase/auth';
import { collection, onSnapshot, query, where, orderBy, updateDoc, setDoc, doc, serverTimestamp } from 'firebase/firestore';
import { auth, db } from '../firebase/config';
import { useCart } from '../context/CartContext';
import LoginModal from '../components/LoginModal';
import ForgotPasswordModal from '../components/ForgotPasswordModal';
import { DEFAULT_SHOP_LOCATION, DEFAULT_DELIVERY_RADIUS_KM } from '../config/geoConfig';
import { geocodeAddress, reverseGeocodeCoords } from '../utils/mapboxGeocode';
import { getDistanceKm } from '../utils/geofence';

const ADMIN_EMAIL = import.meta.env.VITE_ADMIN_EMAIL || 'admin@shop.com';

const STATUS_OPTIONS = [
  'new',
  'confirmed',
  'preparing',
  'out_for_delivery',
  'delivered',
  'cancelled'
];

const statusStyles = {
  new: { background: '#e0f2fe', color: '#075985' },
  confirmed: { background: '#dcfce7', color: '#166534' },
  preparing: { background: '#fef3c7', color: '#92400e' },
  out_for_delivery: { background: '#fef5e7', color: '#152932' },
  delivered: { background: '#dcfce7', color: '#166534' },
  cancelled: { background: '#fee2e2', color: '#991b1b' },
};

const formatStatusLabel = (status) => {
  if (!status) return 'new';
  return status
    .split('_')
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
};

const formatDate = (value) => {
  if (!value) return 'N/A';

  if (typeof value === 'object' && value !== null && typeof value.toDate === 'function') {
    return value.toDate().toLocaleString();
  }

  try {
    return new Date(value).toLocaleString();
  } catch {
    return 'N/A';
  }
};

export default function OrdersPage() {
  const { showToast } = useCart();
  const [orders, setOrders] = useState([]);
  const [selectedOrderId, setSelectedOrderId] = useState(null);
  const [currentUser, setCurrentUser] = useState(null);
  const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
  const [isForgotPasswordModalOpen, setIsForgotPasswordModalOpen] = useState(false);
  const [forgotPasswordEmail, setForgotPasswordEmail] = useState('');
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [ordersError, setOrdersError] = useState('');

  // Admin Shop Location & Boundary Setup state
  const [isLocationModalOpen, setIsLocationModalOpen] = useState(false);
  const [isNotifSidebarOpen, setIsNotifSidebarOpen] = useState(false);
  const [isNotifHovered, setIsNotifHovered] = useState(false);
  const [isNotifMuted, setIsNotifMuted] = useState(() => {
    try {
      return localStorage.getItem('gtraders_admin_notif_muted') === '1';
    } catch {
      return false;
    }
  });
  const knownPendingIdsRef = useRef(new Set());
  const hasInitNotifRef = useRef(false);
  const optimisticStatusRef = useRef(new Map());
  const notifAudioRef = useRef(null);
  const [shopSettings, setShopSettings] = useState({
    lat: DEFAULT_SHOP_LOCATION.lat,
    lng: DEFAULT_SHOP_LOCATION.lng,
    radiusKm: DEFAULT_DELIVERY_RADIUS_KM,
    address: DEFAULT_SHOP_LOCATION.address || 'Main Shop'
  });
  const [isSavingLocation, setIsSavingLocation] = useState(false);
  const [isGeocodingAddress, setIsGeocodingAddress] = useState(false);
  const [locationStatusMsg, setLocationStatusMsg] = useState({ text: '', type: '' });
  const [resolvedAddressCoords, setResolvedAddressCoords] = useState({});
  const attemptedAddressesRef = useRef(new Set());

  useEffect(() => {
    let unsubscribeOrders = null;
    let unsubscribeShop = null;

    const unsubscribeAuth = onAuthStateChanged(auth, (user) => {
      if (unsubscribeOrders) {
        unsubscribeOrders();
        unsubscribeOrders = null;
      }
      if (unsubscribeShop) {
        unsubscribeShop();
        unsubscribeShop = null;
      }

      setIsAuthReady(true);
      setCurrentUser(user);
      const authorizedAdmin = user?.email?.toLowerCase() === ADMIN_EMAIL;
      setIsAdmin(authorizedAdmin);
      setOrdersError('');

      if (!user) {
        setOrders([]);
        setSelectedOrderId(null);
        return;
      }

      // If Admin: query all orders sorted by createdAt desc
      // If Customer: query only their own orders by customer.email
      let ordersQuery;
      if (authorizedAdmin) {
        ordersQuery = query(collection(db, 'orders'), orderBy('createdAt', 'desc'));
      } else {
        ordersQuery = query(
          collection(db, 'orders'),
          where('customer.email', '==', user.email)
        );
      }

      unsubscribeOrders = onSnapshot(ordersQuery, (snapshot) => {
        const list = snapshot.docs.map(docSnap => ({
          id: docSnap.id,
          ...docSnap.data()
        }));

        const optimistic = optimisticStatusRef.current;
        if (optimistic.size) {
          for (let i = 0; i < list.length; i += 1) {
            const order = list[i];
            const key = String(order.orderId || order.id || '');
            if (!key || !optimistic.has(key)) continue;
            const wanted = String(optimistic.get(key) || '').trim().toLowerCase();
            const live = String(order.orderStatus || '').trim().toLowerCase();
            const livePending = !live || live === 'new' || live === 'pending';
            const wantedPending = !wanted || wanted === 'new' || wanted === 'pending';
            if ((livePending && wantedPending) || live === wanted) {
              optimistic.delete(key);
            } else if (livePending && !wantedPending) {
              list[i] = { ...order, orderStatus: optimistic.get(key) };
            } else {
              optimistic.delete(key);
            }
          }
        }

        // Sort descending by date if client-filtered
        list.sort((a, b) => {
          const dateA = new Date(a.createdAt || a.timestamp || 0).getTime();
          const dateB = new Date(b.createdAt || b.timestamp || 0).getTime();
          return dateB - dateA;
        });

        setOrders(list);
        setSelectedOrderId(current => current || list[0]?.orderId || null);
      }, (error) => {
        console.error('Unable to load orders:', error);
        setOrdersError(error.code || 'unknown Firestore error');
      });

      // Listen to shop settings document so both customers and admins use live shop coordinates & radius
      const shopDocRef = doc(db, 'settings', 'shop');
      unsubscribeShop = onSnapshot(shopDocRef, (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          const latNum = Number(data.lat);
          const lngNum = Number(data.lng);
          setShopSettings({
            lat: Number.isFinite(latNum) ? latNum : DEFAULT_SHOP_LOCATION.lat,
            lng: Number.isFinite(lngNum) ? lngNum : DEFAULT_SHOP_LOCATION.lng,
            radiusKm: Number(data.radiusKm) || DEFAULT_DELIVERY_RADIUS_KM,
            address: data.address || '',
            updatedAt: data.updatedAt || null
          });
        }
      }, (err) => {
        console.warn('Could not load shop settings:', err);
      });
    });

    return () => {
      unsubscribeAuth();
      if (unsubscribeOrders) unsubscribeOrders();
      if (unsubscribeShop) unsubscribeShop();
    };
  }, []);

  const selectedOrder = useMemo(
    () => orders.find(order => order.orderId === selectedOrderId) || null,
    [orders, selectedOrderId]
  );

  // Resolve coordinates per order address when missing or mismatched with a legacy shared location
  useEffect(() => {
    let active = true;
    const addressesToResolve = [];
    for (const order of orders) {
      const deliveryAddr = String(order?.customer?.deliveryAddress || '').trim();
      if (!deliveryAddr) continue;
      const loc = order?.customer?.location;
      const locAddr = String(loc?.address || '').trim();
      const hasValidCoords =
        loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lng));
      const needsGeocode = !hasValidCoords || (locAddr && locAddr !== deliveryAddr);
      if (needsGeocode && !resolvedAddressCoords[deliveryAddr] && !attemptedAddressesRef.current.has(deliveryAddr)) {
        attemptedAddressesRef.current.add(deliveryAddr);
        addressesToResolve.push(deliveryAddr);
      }
    }

    if (addressesToResolve.length === 0) return;

    (async () => {
      for (const addr of addressesToResolve) {
        if (!active) break;
        try {
          const geo = await geocodeAddress(addr);
          if (active && geo && Number.isFinite(Number(geo.lat)) && Number.isFinite(Number(geo.lng))) {
            setResolvedAddressCoords(prev => ({
              ...prev,
              [addr]: { lat: Number(geo.lat), lng: Number(geo.lng) }
            }));
          }
        } catch {
          // Leave unresolved if geocoding fails
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [orders, resolvedAddressCoords]);

  const getOrderDistanceInfo = (order) => {
    if (!order) return null;
    const deliveryAddr = String(order?.customer?.deliveryAddress || '').trim();
    const loc = order?.customer?.location;
    const locAddr = String(loc?.address || '').trim();
    const hasValidLocCoords =
      loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lng));
    const locMatchesAddress = !deliveryAddr || !locAddr || locAddr === deliveryAddr;

    let coords = null;
    if (hasValidLocCoords && locMatchesAddress) {
      coords = { lat: Number(loc.lat), lng: Number(loc.lng) };
    } else if (deliveryAddr && resolvedAddressCoords[deliveryAddr]) {
      coords = resolvedAddressCoords[deliveryAddr];
    } else if (hasValidLocCoords) {
      coords = { lat: Number(loc.lat), lng: Number(loc.lng) };
    }

    let dist = null;
    if (coords && Number.isFinite(Number(shopSettings.lat)) && Number.isFinite(Number(shopSettings.lng))) {
      dist = Math.round(getDistanceKm(Number(shopSettings.lat), Number(shopSettings.lng), coords.lat, coords.lng) * 10) / 10;
    } else if (loc && Number.isFinite(Number(loc.distanceKm))) {
      dist = Math.round(Number(loc.distanceKm) * 10) / 10;
    }

    if (dist === null) return null;
    const maxRadius = Number(shopSettings.radiusKm) || DEFAULT_DELIVERY_RADIUS_KM || 5;
    return {
      dist,
      maxRadius,
      isOutOfZone: dist > maxRadius,
      coords
    };
  };

  const pendingNotifOrders = useMemo(
    () =>
      orders.filter(o => {
        const s = String(o.orderStatus || '').trim().toLowerCase();
        return !s || s === 'new' || s === 'pending';
      }),
    [orders]
  );

  useEffect(() => {
    if (!isAdmin) return;
    try {
      notifAudioRef.current = new Audio('/mixkit-positive-notification-951.wav');
      notifAudioRef.current.preload = 'auto';
    } catch {
      notifAudioRef.current = null;
    }
  }, [isAdmin]);

  const playAdminNotifSound = (force = false) => {
    if ((!force && isNotifMuted) || !notifAudioRef.current) return;
    try {
      notifAudioRef.current.currentTime = 0;
      const p = notifAudioRef.current.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {
      // Ignore autoplay restriction errors
    }
  };

  useEffect(() => {
    if (!isAdmin) {
      knownPendingIdsRef.current = new Set();
      hasInitNotifRef.current = false;
      return;
    }

    const nextIds = new Set(pendingNotifOrders.map(o => String(o.orderId || o.id || '')).filter(Boolean));
    let hasNew = false;
    if (hasInitNotifRef.current) {
      for (const id of nextIds) {
        if (!knownPendingIdsRef.current.has(id)) {
          hasNew = true;
          break;
        }
      }
    }
    knownPendingIdsRef.current = nextIds;
    hasInitNotifRef.current = true;

    if (hasNew) {
      playAdminNotifSound(false);
    }
  }, [isAdmin, pendingNotifOrders]);

  const handleStatusChange = async (orderId, nextStatus) => {
    if (!isAdmin) return;
    const targetOrder = orders.find(order => order.orderId === orderId);
    if (!targetOrder) return;

    const statusKey = String(targetOrder.orderId || targetOrder.id || orderId);
    optimisticStatusRef.current.set(statusKey, nextStatus);
    setOrders(prev =>
      prev.map(order =>
        order.orderId === orderId || order.id === orderId
          ? { ...order, orderStatus: nextStatus }
          : order
      )
    );

    try {
      await updateDoc(doc(db, 'orders', targetOrder.id), {
        orderStatus: nextStatus,
        updatedAt: serverTimestamp()
      });
    } catch (err) {
      optimisticStatusRef.current.delete(statusKey);
      setOrders(prev =>
        prev.map(order =>
          order.orderId === orderId || order.id === orderId
            ? { ...order, orderStatus: targetOrder.orderStatus }
            : order
        )
      );
      showToast?.(`Failed to update order status: ${err.message}`, 'error');
    }
  };

  const handleGeocodeStoreAddress = async () => {
    const addressToFind = shopSettings.address?.trim();
    if (!addressToFind) {
      setLocationStatusMsg({ text: 'Please enter a shop address to locate.', type: 'error' });
      return;
    }
    setIsGeocodingAddress(true);
    setLocationStatusMsg({ text: '🔍 Geocoding shop address...', type: 'info' });
    try {
      const res = await geocodeAddress(addressToFind);
      setShopSettings(prev => ({
        ...prev,
        lat: Math.round(res.lat * 100000) / 100000,
        lng: Math.round(res.lng * 100000) / 100000,
        address: res.formatted || prev.address,
      }));
      setLocationStatusMsg({
        text: `✅ Address located: ${res.formatted || `${res.lat}, ${res.lng}`}`,
        type: 'success'
      });
    } catch (err) {
      setLocationStatusMsg({
        text: `Could not geocode address: ${err.message}`,
        type: 'error'
      });
    } finally {
      setIsGeocodingAddress(false);
    }
  };

  const handleReverseGeocodeStoreCoords = async (customLat, customLng) => {
    const latToUse = customLat !== undefined ? parseFloat(customLat) : parseFloat(shopSettings.lat);
    const lngToUse = customLng !== undefined ? parseFloat(customLng) : parseFloat(shopSettings.lng);

    if (isNaN(latToUse) || isNaN(lngToUse) || latToUse < -90 || latToUse > 90 || lngToUse < -180 || lngToUse > 180) {
      setLocationStatusMsg({ text: 'Please enter valid numerical coordinates to autofill address.', type: 'error' });
      return;
    }

    setLocationStatusMsg({ text: '🔍 Autofilling address from coordinates...', type: 'info' });
    try {
      const address = await reverseGeocodeCoords(latToUse, lngToUse);
      if (address) {
        setShopSettings(prev => ({ ...prev, address }));
        setLocationStatusMsg({ text: `📍 Address autofilled: ${address}`, type: 'success' });
      }
    } catch (err) {
      setLocationStatusMsg({ text: `Could not autofill address: ${err.message}`, type: 'error' });
    }
  };

  const handleDetectGPS = () => {
    if (!navigator.geolocation) {
      setLocationStatusMsg({ text: 'Geolocation is not supported by this browser.', type: 'error' });
      return;
    }
    setLocationStatusMsg({ text: 'Acquiring GPS coordinates...', type: 'info' });
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const detectedLat = Math.round(pos.coords.latitude * 100000) / 100000;
        const detectedLng = Math.round(pos.coords.longitude * 100000) / 100000;
        setShopSettings(prev => ({
          ...prev,
          lat: detectedLat,
          lng: detectedLng,
        }));
        setLocationStatusMsg({ text: '📍 Coordinates detected! Resolving address...', type: 'info' });
        try {
          const resolvedAddress = await reverseGeocodeCoords(detectedLat, detectedLng);
          if (resolvedAddress) {
            setShopSettings(prev => ({
              ...prev,
              lat: detectedLat,
              lng: detectedLng,
              address: resolvedAddress
            }));
            setLocationStatusMsg({ text: `✅ GPS detected and address autofilled: ${resolvedAddress}`, type: 'success' });
          }
        } catch {
          setLocationStatusMsg({ text: '📍 Coordinates detected from device GPS!', type: 'success' });
        }
      },
      (err) => {
        setLocationStatusMsg({ text: `GPS error: ${err.message}`, type: 'error' });
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const handleSaveShopLocation = async (e) => {
    e.preventDefault();
    if (!isAdmin) return;
    setIsSavingLocation(true);
    setLocationStatusMsg({ text: '', type: '' });

    let latNum = parseFloat(shopSettings.lat);
    let lngNum = parseFloat(shopSettings.lng);
    let radiusNum = parseFloat(shopSettings.radiusKm);

    if (isNaN(radiusNum) || radiusNum <= 0) {
      radiusNum = DEFAULT_DELIVERY_RADIUS_KM || 5;
    }

    // Auto-geocode address if coordinates are missing but address is provided
    if ((isNaN(latNum) || isNaN(lngNum)) && shopSettings.address?.trim()) {
      try {
        setLocationStatusMsg({ text: '🔍 Geocoding shop address...', type: 'info' });
        const res = await geocodeAddress(shopSettings.address.trim());
        latNum = Math.round(res.lat * 100000) / 100000;
        lngNum = Math.round(res.lng * 100000) / 100000;
        setShopSettings(prev => ({
          ...prev,
          lat: latNum,
          lng: lngNum,
          radiusKm: radiusNum,
          address: res.formatted || prev.address
        }));
      } catch (geoErr) {
        setLocationStatusMsg({
          text: `Could not geocode address: ${geoErr.message}. Please enter coordinates manually.`,
          type: 'error'
        });
        setIsSavingLocation(false);
        return;
      }
    }

    if (isNaN(latNum) || isNaN(lngNum)) {
      setLocationStatusMsg({
        text: 'Please enter a shop address to locate or provide numerical latitude and longitude.',
        type: 'error'
      });
      setIsSavingLocation(false);
      return;
    }

    try {
      await setDoc(doc(db, 'settings', 'shop'), {
        lat: latNum,
        lng: lngNum,
        radiusKm: radiusNum,
        address: shopSettings.address || '',
        updatedAt: serverTimestamp(),
        updatedBy: auth.currentUser?.email || ADMIN_EMAIL
      }, { merge: true });

      setLocationStatusMsg({
        text: '✅ Shop location & delivery boundary saved successfully!',
        type: 'success'
      });
      setTimeout(() => {
        setIsLocationModalOpen(false);
        setLocationStatusMsg({ text: '', type: '' });
      }, 1400);
    } catch (err) {
      console.error('Failed to save shop settings:', err);
      const isPermError = err.code === 'permission-denied' || err.message?.includes('permissions');
      setLocationStatusMsg({
        text: isPermError
          ? `Permission denied: Signed in as '${auth.currentUser?.email || 'none'}'. Ensure you are logged in as '${ADMIN_EMAIL}' and Firestore rules permit writes to /settings/shop.`
          : `Error saving: ${err.message}`,
        type: 'error'
      });
    } finally {
      setIsSavingLocation(false);
    }
  };

  if (!isAuthReady) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: '#f8fafc', color: '#0f172a' }}>
        <p>Loading orders...</p>
      </div>
    );
  }

  // Not signed in
  if (!currentUser) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: '#ffffff', color: '#152932', padding: '2rem' }}>
        <div style={{ maxWidth: '420px', textAlign: 'center', background: '#f5f5f5', border: '1px solid #e2e8ec', borderRadius: '16px', padding: '2.5rem 2rem', boxShadow: '0 12px 30px rgba(21,41,50,0.08)' }}>
          <div style={{ fontSize: '2.5rem', marginBottom: '0.8rem' }}>📦</div>
          <h1 style={{ margin: '0 0 0.5rem', color: '#152932' }}>My Orders</h1>
          <p style={{ color: '#5e6f79', marginBottom: '1.5rem', lineHeight: 1.5 }}>
            Please sign in to view your orders and track their delivery status.
          </p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', alignItems: 'center' }}>
            <button
              type="button"
              onClick={() => {
                setIsForgotPasswordModalOpen(false);
                setIsLoginModalOpen(true);
              }}
              style={{
                background: '#152932',
                color: '#fff',
                padding: '0.75rem 1.5rem',
                borderRadius: '10px',
                fontWeight: 700,
                border: 'none',
                cursor: 'pointer',
                width: '100%',
                fontSize: '0.95rem',
              }}
            >
              Log In to View Orders
            </button>
            <button
              type="button"
              onClick={() => {
                setIsLoginModalOpen(false);
                setIsForgotPasswordModalOpen(true);
              }}
              style={{
                background: 'none',
                border: 'none',
                color: '#e8a020',
                fontWeight: 700,
                cursor: 'pointer',
                fontSize: '0.88rem',
                padding: '0.25rem',
              }}
            >
              Forgot Password?
            </button>
            <Link
              to="/"
              style={{
                color: '#152932',
                fontWeight: 600,
                textDecoration: 'none',
                fontSize: '0.88rem',
              }}
            >
              ← Back to GTraders
            </Link>
          </div>
        </div>

        <LoginModal
          isOpen={isLoginModalOpen}
          onClose={() => setIsLoginModalOpen(false)}
          onSwitchToSignUp={null}
          onForgotPassword={(typedEmail) => {
            setForgotPasswordEmail(typedEmail || '');
            setIsLoginModalOpen(false);
            setIsForgotPasswordModalOpen(true);
          }}
          showToast={showToast}
          auth={auth}
        />

        <ForgotPasswordModal
          isOpen={isForgotPasswordModalOpen}
          onClose={() => setIsForgotPasswordModalOpen(false)}
          onBackToLogin={() => {
            setIsForgotPasswordModalOpen(false);
            setIsLoginModalOpen(true);
          }}
          auth={auth}
          showToast={showToast}
          initialEmail={forgotPasswordEmail}
        />
      </div>
    );
  }

  // Error loading orders
  if (ordersError) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: '#ffffff', color: '#152932', padding: '2rem' }}>
        <div style={{ maxWidth: '440px', textAlign: 'center', background: '#f5f5f5', border: '1px solid #e2e8ec', borderRadius: '16px', padding: '2.5rem 2rem', boxShadow: '0 12px 30px rgba(21,41,50,0.08)' }}>
          <div style={{ fontSize: '2.5rem', marginBottom: '0.8rem' }}>⚠️</div>
          <h1>Orders</h1>
          <p style={{ color: '#ef4444', marginBottom: '1.5rem' }}>
            Unable to load orders ({ordersError}).
          </p>
          <Link to="/" style={{ color: '#152932', fontWeight: 700, textDecoration: 'none' }}>← Back to GTraders</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="orders-page-shell">
      <div className="orders-page-inner">
        <div className="orders-header">
          <div>
            <div style={{ fontSize: '0.75rem', letterSpacing: '0.12em', textTransform: 'uppercase', color: '#5e6f79', fontWeight: 700 }}>
              {isAdmin ? 'GTraders Admin Portal' : 'GTraders Customer Account'}
            </div>
            <h1 style={{ margin: '0.2rem 0 0', fontSize: 'clamp(1.45rem, 3vw, 2rem)' }}>
              {isAdmin ? 'Orders Management' : 'My Orders'}
            </h1>
            <p style={{ margin: '0.2rem 0 0', color: '#5e6f79', fontSize: '0.85rem', wordBreak: 'break-word' }}>
              Signed in as <strong>{currentUser.email}</strong> {isAdmin && <span style={{ color: '#e8a020', fontWeight: 700 }}>(Admin)</span>}
            </p>
          </div>

          <div className="orders-header-actions">
            {isAdmin && (
              <div
                style={{ position: 'relative', display: 'inline-flex' }}
                onMouseEnter={() => setIsNotifHovered(true)}
                onMouseLeave={() => setIsNotifHovered(false)}
              >
                <button
                  type="button"
                  aria-label="Order notifications"
                  onClick={() => {
                    setIsNotifHovered(false);
                    setIsNotifSidebarOpen(prev => !prev);
                  }}
                  style={{
                    position: 'relative',
                    width: '44px',
                    height: '44px',
                    borderRadius: '999px',
                    background: '#152932',
                    color: '#ffffff',
                    border: 'none',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    boxShadow: '0 4px 12px rgba(21, 41, 50, 0.2)',
                  }}
                >
                  <svg width="20" height="20" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
                  </svg>
                  {pendingNotifOrders.length > 0 && (
                    <span
                      style={{
                        position: 'absolute',
                        top: '-4px',
                        right: '-4px',
                        minWidth: '20px',
                        height: '20px',
                        padding: '0 5px',
                        borderRadius: '999px',
                        background: '#e8a020',
                        color: '#152932',
                        border: '2px solid #ffffff',
                        fontSize: '11px',
                        fontWeight: 800,
                        lineHeight: '16px',
                        textAlign: 'center',
                      }}
                    >
                      {pendingNotifOrders.length > 99 ? '99+' : pendingNotifOrders.length}
                    </span>
                  )}
                </button>

                {isNotifHovered && (
                  <div
                    style={{
                      position: 'absolute',
                      top: 'calc(100% + 8px)',
                      right: 0,
                      width: '320px',
                      background: '#ffffff',
                      border: '1px solid #e2e8ec',
                      borderTop: '3px solid #e8a020',
                      borderRadius: '12px',
                      boxShadow: '0 14px 34px rgba(21,41,50,0.18)',
                      zIndex: 90,
                      overflow: 'hidden',
                    }}
                  >
                    <div style={{ padding: '10px 14px', background: '#f5f5f5', borderBottom: '1px solid #e2e8ec', fontWeight: 700, fontSize: '0.85rem', display: 'flex', justifyContent: 'space-between' }}>
                      <span>Pending Orders</span>
                      <span style={{ color: '#e8a020' }}>{pendingNotifOrders.length}</span>
                    </div>
                    <div style={{ maxHeight: '260px', overflowY: 'auto' }}>
                      {pendingNotifOrders.length === 0 ? (
                        <div style={{ padding: '14px', textAlign: 'center', fontSize: '0.82rem', color: '#64748b' }}>
                          No pending orders right now.
                        </div>
                      ) : (
                        pendingNotifOrders.slice(0, 6).map(o => {
                          const qty = (o.items || []).reduce((s, i) => s + (Number(i.quantity) || 1), 0);
                          const firstItem = o.items?.[0]?.name;
                          const desc = `${o.customer?.name || o.customer?.email || 'Customer'} • ${firstItem ? `${firstItem}${o.items.length > 1 ? ` +${o.items.length - 1} more` : ''}` : `${qty} items`} • ₹${Number(o.pricing?.grandTotal || 0).toFixed(2)}`;
                          return (
                            <button
                              key={o.id}
                              type="button"
                              onClick={() => {
                                setSelectedOrderId(o.orderId);
                                setIsNotifHovered(false);
                                setIsNotifSidebarOpen(true);
                              }}
                              style={{
                                width: '100%',
                                textAlign: 'left',
                                background: '#ffffff',
                                border: 'none',
                                borderBottom: '1px solid #eef2f5',
                                padding: '10px 14px',
                                cursor: 'pointer',
                              }}
                            >
                              <div style={{ fontWeight: 800, fontSize: '0.82rem', color: '#152932' }}>{o.orderId}</div>
                              <div style={{ fontSize: '0.78rem', color: '#475569', marginTop: '2px' }}>{desc}</div>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  setLocationStatusMsg({ text: '', type: '' });
                  setIsLocationModalOpen(true);
                }}
                style={{
                  background: '#152932',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '12px',
                  padding: '0.8rem 1.2rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  boxShadow: '0 4px 14px rgba(21, 41, 50, 0.22)'
                }}
              >
                <span>📍</span>
                <span>Shop Location & Radius ({shopSettings.radiusKm} km)</span>
              </button>
            )}

            <Link
              to="/"
              style={{
                background: '#f5f5f5',
                color: '#152932',
                border: '1px solid #e2e8ec',
                borderRadius: '12px',
                padding: '0.8rem 1.1rem',
                fontWeight: 700,
                textDecoration: 'none',
                display: 'inline-block'
              }}
            >
              ← Back to GTraders
            </Link>
          </div>
        </div>

        <div className="orders-layout-grid">
          {/* Order Queue */}
          <div className="orders-panel" style={{ background: '#f5f5f5', borderRadius: '18px', border: '1px solid #e2e8ec', overflow: 'hidden', boxShadow: '0 10px 22px rgba(21,41,50,0.04)' }}>
            <div style={{ padding: '0.9rem 1rem 0.65rem', borderBottom: '1px solid #e2e8ec', fontWeight: 700, fontSize: '0.98rem' }}>
              {isAdmin ? `All Orders (${orders.length})` : `Your Order History (${orders.length})`}
            </div>

            <div className="orders-panel-scroll">
              {orders.length === 0 ? (
                <div style={{ padding: '2.5rem 1rem', textAlign: 'center', color: '#5e6f79' }}>
                  {isAdmin
                    ? 'No orders in the database yet.'
                    : 'You have not placed any orders yet. Browse GTraders to place an order!'}
                </div>
              ) : (
                orders.map(order => (
                  <button
                    key={order.id}
                    onClick={() => setSelectedOrderId(order.orderId)}
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      background: order.orderId === selectedOrderId ? '#ffffff' : '#f5f5f5',
                      border: 'none',
                      borderBottom: '1px solid #e2e8ec',
                      padding: '1rem',
                      cursor: 'pointer',
                      borderLeft: order.orderId === selectedOrderId ? '4px solid #e8a020' : '4px solid transparent'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontWeight: 700 }}>{order.orderId}</span>
                      <span style={{ ...statusStyles[order.orderStatus] || statusStyles.new, borderRadius: '999px', padding: '0.2rem 0.6rem', fontSize: '0.75rem', fontWeight: 700 }}>
                        {formatStatusLabel(order.orderStatus)}
                      </span>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '0.8rem', color: '#475569', fontSize: '0.8rem' }}>
                      <span>{formatDate(order.timestamp || order.createdAt)}</span>
                      <strong>₹{Number(order.pricing?.grandTotal || 0).toFixed(2)}</strong>
                    </div>

                    {(() => {
                      const info = getOrderDistanceInfo(order);
                      if (!info) return null;
                      return (
                        <div style={{ marginTop: '0.4rem', fontSize: '0.75rem', color: info.isOutOfZone ? '#dc2626' : '#16a34a', fontWeight: 600 }}>
                          {info.isOutOfZone ? `⚠️ Out of Zone (${info.dist} km)` : `📍 ${info.dist} km away`}
                        </div>
                      );
                    })()}
                  </button>
                ))
              )}
            </div>
          </div>

          {/* Order Details */}
          <div className="orders-panel orders-panel-scroll" style={{ background: '#f5f5f5', borderRadius: '18px', border: '1px solid #e2e8ec', padding: '1.15rem', boxShadow: '0 10px 22px rgba(21,41,50,0.04)' }}>
            {selectedOrder ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.8rem', marginBottom: '1.2rem', flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ color: '#64748b', fontSize: '0.76rem', textTransform: 'uppercase', letterSpacing: '0.08em' }}>Order Details</div>
                    <h2 style={{ margin: '0.2rem 0 0', fontSize: '1.7rem' }}>{selectedOrder.orderId}</h2>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                    <label style={{ fontSize: '0.82rem', fontWeight: 700, color: '#475569' }}>Status:</label>
                    {isAdmin ? (
                      <select
                        value={selectedOrder.orderStatus || 'new'}
                        onChange={(e) => handleStatusChange(selectedOrder.orderId, e.target.value)}
                        style={{
                          padding: '0.4rem 0.75rem',
                          borderRadius: '10px',
                          border: '1px solid #cbd5e1',
                          background: '#fff',
                          fontWeight: 700,
                          fontSize: '0.85rem',
                          cursor: 'pointer'
                        }}
                      >
                        {STATUS_OPTIONS.map(s => (
                          <option key={s} value={s}>{formatStatusLabel(s)}</option>
                        ))}
                      </select>
                    ) : (
                      <span
                        style={{
                          ...statusStyles[selectedOrder.orderStatus] || statusStyles.new,
                          borderRadius: '999px',
                          padding: '0.35rem 0.85rem',
                          fontSize: '0.85rem',
                          fontWeight: 700
                        }}
                      >
                        {formatStatusLabel(selectedOrder.orderStatus)}
                      </span>
                    )}
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '0.9rem' }}>
                    <div style={{ color: '#64748b', fontSize: '0.76rem', textTransform: 'uppercase', letterSpacing: '0.08em' }}>Customer</div>
                    <div style={{ fontWeight: 700, marginTop: '0.4rem' }}>{selectedOrder.customer?.name || 'Unknown'}</div>
                    <div style={{ color: '#475569', marginTop: '0.2rem' }}>{selectedOrder.customer?.email || selectedOrder.customer?.contact || 'No contact'}</div>
                  </div>

                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '0.9rem' }}>
                    <div style={{ color: '#64748b', fontSize: '0.76rem', textTransform: 'uppercase', letterSpacing: '0.08em' }}>Total</div>
                    <div style={{ fontWeight: 800, fontSize: '1.6rem', marginTop: '0.35rem' }}>₹{Number(selectedOrder.pricing?.grandTotal || 0).toFixed(2)}</div>
                  </div>

                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '0.9rem' }}>
                    <div style={{ color: '#64748b', fontSize: '0.76rem', textTransform: 'uppercase', letterSpacing: '0.08em' }}>Placed</div>
                    <div style={{ marginTop: '0.45rem', color: '#334155' }}>{formatDate(selectedOrder.timestamp || selectedOrder.createdAt || selectedOrder.updatedAt)}</div>
                  </div>

                  {(() => {
                    const info = getOrderDistanceInfo(selectedOrder);
                    if (!info) return null;
                    return (
                      <div style={{
                        background: info.isOutOfZone ? '#fef2f2' : '#f0fdf4',
                        border: `1px solid ${info.isOutOfZone ? '#fecaca' : '#bbf7d0'}`,
                        borderRadius: '12px',
                        padding: '0.9rem'
                      }}>
                        <div style={{
                          color: info.isOutOfZone ? '#991b1b' : '#166534',
                          fontSize: '0.76rem',
                          textTransform: 'uppercase',
                          letterSpacing: '0.08em',
                          fontWeight: 700
                        }}>
                          {info.isOutOfZone ? '⚠️ Delivery Boundary Warning' : '📍 Verified Distance'}
                        </div>
                        <div style={{
                          fontWeight: 800,
                          fontSize: '1.3rem',
                          color: info.isOutOfZone ? '#dc2626' : '#166534',
                          marginTop: '0.35rem'
                        }}>
                          {info.dist} km away
                        </div>
                        <div style={{
                          color: info.isOutOfZone ? '#b91c1c' : '#16a34a',
                          fontSize: '0.74rem',
                          marginTop: '0.2rem',
                          fontWeight: 600
                        }}>
                          {info.isOutOfZone
                            ? `Out of delivery radius (Max: ${info.maxRadius} km)`
                            : `Within ${info.maxRadius} km delivery zone`}
                        </div>
                      </div>
                    );
                  })()}
                </div>

                <div style={{ marginBottom: '1.2rem' }}>
                  <div style={{ fontWeight: 700, marginBottom: '0.5rem' }}>Delivery Address</div>
                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '0.9rem', color: '#334155' }}>
                    {selectedOrder.customer?.deliveryAddress || 'No address provided'}
                  </div>
                </div>

                <div style={{ marginBottom: '1.2rem' }}>
                  <div style={{ fontWeight: 700, marginBottom: '0.5rem' }}>Order Items</div>
                  <div style={{ border: '1px solid #e2e8f0', borderRadius: '12px', overflow: 'hidden' }}>
                    {selectedOrder.items?.map(item => (
                      <div key={`${selectedOrder.orderId}-${item.productId}`} style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', padding: '0.9rem 1rem', borderBottom: '1px solid #edf2f7' }}>
                        <div>
                          <div style={{ fontWeight: 700 }}>{item.name}</div>
                          <div style={{ color: '#64748b', fontSize: '0.8rem' }}>{item.quantity} x ₹{Number(item.unitPrice || 0).toFixed(2)}</div>
                        </div>
                        <div style={{ fontWeight: 700 }}>₹{Number(item.itemTotal || 0).toFixed(2)}</div>
                      </div>
                    ))}
                  </div>
                </div>

                <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '0.9rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.4rem' }}>
                    <span>Subtotal</span>
                    <strong>₹{Number(selectedOrder.pricing?.subtotal || 0).toFixed(2)}</strong>
                  </div>
                  {Number(selectedOrder.pricing?.tax || 0) > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.4rem' }}>
                      <span>Tax</span>
                      <strong>₹{Number(selectedOrder.pricing.tax).toFixed(2)}</strong>
                    </div>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '1.1rem', fontWeight: 800 }}>
                    <span>Total</span>
                    <span>₹{Number(selectedOrder.pricing?.grandTotal || 0).toFixed(2)}</span>
                  </div>
                </div>
              </>
            ) : (
              <div style={{ textAlign: 'center', padding: '4rem 1rem', color: '#64748b' }}>
                Select an order from the list to view full details.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Admin Shop Location & Boundary Setup Modal */}
      {isAdmin && isLocationModalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(4px)',
            display: 'grid',
            placeItems: 'center',
            zIndex: 9999,
            padding: '1.5rem'
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsLocationModalOpen(false);
          }}
        >
          <div
            style={{
              background: '#fff',
              borderRadius: '20px',
              maxWidth: '520px',
              width: '100%',
              padding: '2rem',
              boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)',
              position: 'relative'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1.2rem' }}>
              <div>
                <div style={{ fontSize: '0.78rem', letterSpacing: '0.1em', textTransform: 'uppercase', color: '#e8a020', fontWeight: 800 }}>
                  GTraders Admin Configuration
                </div>
                <h2 style={{ margin: '0.2rem 0 0', fontSize: '1.45rem' }}>📍 Shop Location & Boundary</h2>
              </div>
              <button
                type="button"
                onClick={() => setIsLocationModalOpen(false)}
                style={{ background: 'none', border: 'none', fontSize: '1.5rem', cursor: 'pointer', color: '#64748b', padding: '0.2rem' }}
              >
                ✕
              </button>
            </div>

            <p style={{ color: '#64748b', fontSize: '0.88rem', margin: '0 0 1.5rem', lineHeight: 1.5 }}>
              Configure the shop's physical coordinates and maximum delivery radius. Customers beyond this boundary will be blocked from checking out on the storefront.
            </p>

            <form onSubmit={handleSaveShopLocation}>
              <div style={{ marginBottom: '1rem' }}>
                <label style={{ display: 'block', fontWeight: 700, fontSize: '0.85rem', marginBottom: '0.35rem', color: '#334155' }}>
                  Shop Address / Location Label
                </label>
                <input
                  type="text"
                  placeholder="e.g. Shop #12, Market Square, New Delhi"
                  value={shopSettings.address}
                  onChange={(e) => setShopSettings(prev => ({ ...prev, address: e.target.value }))}
                  style={{
                    width: '100%',
                    padding: '0.7rem 0.9rem',
                    border: '1px solid #cbd5e1',
                    borderRadius: '10px',
                    fontSize: '0.95rem',
                    boxSizing: 'border-box'
                  }}
                />
                <button
                  type="button"
                  onClick={handleGeocodeStoreAddress}
                  disabled={isGeocodingAddress}
                  style={{
                    marginTop: '0.45rem',
                    background: '#2563eb',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '8px',
                    padding: '0.45rem 0.8rem',
                    fontSize: '0.82rem',
                    fontWeight: 700,
                    cursor: isGeocodingAddress ? 'not-allowed' : 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                    opacity: isGeocodingAddress ? 0.7 : 1
                  }}
                >
                  <span>{isGeocodingAddress ? '⏳' : '🔍'}</span>
                  <span>{isGeocodingAddress ? 'Locating...' : 'Locate Address on Map (Geocode)'}</span>
                </button>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.8rem', marginBottom: '1rem' }}>
                <div>
                  <label style={{ display: 'block', fontWeight: 700, fontSize: '0.85rem', marginBottom: '0.35rem', color: '#334155' }}>
                    Shop Latitude
                  </label>
                  <input
                    type="number"
                    step="any"
                    required
                    value={shopSettings.lat}
                    onChange={(e) => setShopSettings(prev => ({ ...prev, lat: e.target.value }))}
                    onBlur={() => {
                      const lt = parseFloat(shopSettings.lat);
                      const lg = parseFloat(shopSettings.lng);
                      if (!isNaN(lt) && !isNaN(lg) && lt >= -90 && lt <= 90 && lg >= -180 && lg <= 180) {
                        handleReverseGeocodeStoreCoords(lt, lg);
                      }
                    }}
                    style={{
                      width: '100%',
                      padding: '0.7rem 0.9rem',
                      border: '1px solid #cbd5e1',
                      borderRadius: '10px',
                      fontSize: '0.95rem',
                      boxSizing: 'border-box'
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontWeight: 700, fontSize: '0.85rem', marginBottom: '0.35rem', color: '#334155' }}>
                    Shop Longitude
                  </label>
                  <input
                    type="number"
                    step="any"
                    required
                    value={shopSettings.lng}
                    onChange={(e) => setShopSettings(prev => ({ ...prev, lng: e.target.value }))}
                    onBlur={() => {
                      const lt = parseFloat(shopSettings.lat);
                      const lg = parseFloat(shopSettings.lng);
                      if (!isNaN(lt) && !isNaN(lg) && lt >= -90 && lt <= 90 && lg >= -180 && lg <= 180) {
                        handleReverseGeocodeStoreCoords(lt, lg);
                      }
                    }}
                    style={{
                      width: '100%',
                      padding: '0.7rem 0.9rem',
                      border: '1px solid #cbd5e1',
                      borderRadius: '10px',
                      fontSize: '0.95rem',
                      boxSizing: 'border-box'
                    }}
                  />
                </div>
              </div>

              <div style={{ marginBottom: '1.2rem' }}>
                <label style={{ display: 'block', fontWeight: 700, fontSize: '0.85rem', marginBottom: '0.35rem', color: '#334155' }}>
                  Delivery Radius (Kilometers)
                </label>
                <input
                  type="number"
                  min="0.1"
                  step="0.5"
                  required
                  value={shopSettings.radiusKm}
                  onChange={(e) => setShopSettings(prev => ({ ...prev, radiusKm: e.target.value }))}
                  style={{
                    width: '100%',
                    padding: '0.7rem 0.9rem',
                    border: '1px solid #cbd5e1',
                    borderRadius: '10px',
                    fontSize: '0.95rem',
                    boxSizing: 'border-box'
                  }}
                />
                <span style={{ fontSize: '0.76rem', color: '#64748b', display: 'block', marginTop: '0.25rem' }}>
                  Orders from customer locations farther than {shopSettings.radiusKm || 0} km will be blocked.
                </span>
              </div>

              <div style={{ marginBottom: '1.2rem' }}>
                <button
                  type="button"
                  onClick={handleDetectGPS}
                  style={{
                    background: '#f1f5f9',
                    color: '#0f172a',
                    border: '1px solid #cbd5e1',
                    borderRadius: '10px',
                    padding: '0.65rem 1rem',
                    fontSize: '0.85rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                    width: '100%',
                    justifyContent: 'center'
                  }}
                >
                  <span>📡</span>
                  <span>Detect GPS Coords</span>
                </button>
              </div>

              {locationStatusMsg.text && (
                <div
                  style={{
                    padding: '0.7rem 0.9rem',
                    borderRadius: '10px',
                    fontSize: '0.85rem',
                    fontWeight: 600,
                    marginBottom: '1rem',
                    background: locationStatusMsg.type === 'error' ? '#fee2e2' : locationStatusMsg.type === 'success' ? '#dcfce7' : '#e0f2fe',
                    color: locationStatusMsg.type === 'error' ? '#991b1b' : locationStatusMsg.type === 'success' ? '#166534' : '#075985'
                  }}
                >
                  {locationStatusMsg.text}
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
                <button
                  type="button"
                  onClick={() => setIsLocationModalOpen(false)}
                  style={{
                    background: '#fff',
                    color: '#475569',
                    border: '1px solid #cbd5e1',
                    borderRadius: '10px',
                    padding: '0.7rem 1.2rem',
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                >
                  Cancel
                </button>

                <button
                  type="submit"
                  disabled={isSavingLocation}
                  style={{
                    background: '#e8a020',
                    color: '#152932',
                    border: 'none',
                    borderRadius: '10px',
                    padding: '0.7rem 1.4rem',
                    fontWeight: 700,
                    cursor: isSavingLocation ? 'not-allowed' : 'pointer',
                    opacity: isSavingLocation ? 0.7 : 1,
                    boxShadow: '0 4px 12px rgba(232, 160, 32, 0.3)'
                  }}
                >
                  {isSavingLocation ? 'Saving...' : '💾 Save Settings'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Admin Notification Sidebar */}
      {isAdmin && isNotifSidebarOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(21, 41, 50, 0.52)',
            backdropFilter: 'blur(3px)',
            zIndex: 9998,
            display: 'flex',
            justifyContent: 'flex-end',
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsNotifSidebarOpen(false);
          }}
        >
          <aside
            style={{
              width: 'min(460px, 100vw)',
              height: '100%',
              background: '#ffffff',
              display: 'flex',
              flexDirection: 'column',
              boxShadow: '-8px 0 32px rgba(21, 41, 50, 0.25)',
            }}
          >
            <div style={{ background: '#152932', color: '#ffffff', padding: '16px 18px', borderBottom: '3px solid #e8a020', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
              <div>
                <h3 style={{ margin: 0, color: '#ffffff', fontSize: '1.1rem' }}>🔔 Order Notifications</h3>
                <div style={{ fontSize: '0.78rem', color: '#cbd5e1', marginTop: '2px' }}>
                  {pendingNotifOrders.length} pending order{pendingNotifOrders.length === 1 ? '' : 's'}
                </div>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => {
                    setIsNotifMuted(prev => {
                      const next = !prev;
                      try { localStorage.setItem('gtraders_admin_notif_muted', next ? '1' : '0'); } catch {}
                      return next;
                    });
                  }}
                  style={{ background: 'rgba(255,255,255,0.14)', color: '#fff', border: '1px solid rgba(255,255,255,0.22)', borderRadius: '8px', padding: '6px 10px', fontSize: '0.76rem', fontWeight: 700, cursor: 'pointer' }}
                >
                  {isNotifMuted ? '🔇 Muted' : '🔊 Sound On'}
                </button>
                <button
                  type="button"
                  onClick={() => setIsNotifSidebarOpen(false)}
                  style={{ background: 'rgba(255,255,255,0.14)', color: '#fff', border: '1px solid rgba(255,255,255,0.22)', borderRadius: '8px', padding: '6px 10px', fontSize: '0.76rem', fontWeight: 700, cursor: 'pointer' }}
                >
                  ✕
                </button>
              </div>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: '14px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {pendingNotifOrders.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '40px 16px', color: '#64748b', background: '#f5f5f5', border: '1px dashed #e2e8ec', borderRadius: '12px' }}>
                  ✅ All caught up! No pending orders awaiting review.
                </div>
              ) : (
                pendingNotifOrders.map(o => (
                  <div
                    key={o.id}
                    style={{
                      background: '#f5f5f5',
                      border: '1px solid #e2e8ec',
                      borderLeft: '4px solid #e8a020',
                      borderRadius: '12px',
                      padding: '14px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '10px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div>
                        <div style={{ fontWeight: 800, color: '#152932' }}>{o.orderId}</div>
                        <div style={{ fontSize: '0.75rem', color: '#64748b' }}>{formatDate(o.timestamp || o.createdAt)}</div>
                      </div>
                      <span style={{ background: '#fef5e7', color: '#152932', border: '1px solid #f5d499', borderRadius: '999px', padding: '3px 9px', fontSize: '0.72rem', fontWeight: 800 }}>
                        Pending
                      </span>
                    </div>

                    <div style={{ background: '#ffffff', border: '1px solid #e2e8ec', borderRadius: '8px', padding: '9px 11px', fontSize: '0.82rem', lineHeight: 1.45 }}>
                      <div><strong>Customer:</strong> {o.customer?.name || 'Customer'}</div>
                      <div><strong>Contact:</strong> {o.customer?.email || o.customer?.contact || 'N/A'}</div>
                      <div><strong>Address:</strong> {o.customer?.deliveryAddress || 'No address provided'}</div>
                    </div>

                    <div style={{ background: '#ffffff', border: '1px solid #e2e8ec', borderRadius: '8px', padding: '8px 11px', fontSize: '0.82rem' }}>
                      {(o.items || []).map(item => (
                        <div key={`${o.orderId}-${item.productId}`} style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0', borderBottom: '1px dashed #e2e8ec' }}>
                          <span>{item.name} × {item.quantity}</span>
                          <strong>₹{Number(item.itemTotal || 0).toFixed(2)}</strong>
                        </div>
                      ))}
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800, paddingTop: '6px' }}>
                        <span>Total</span>
                        <span>₹{Number(o.pricing?.grandTotal || 0).toFixed(2)}</span>
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button
                        type="button"
                        onClick={() => handleStatusChange(o.orderId, 'confirmed')}
                        style={{ flex: 1, background: '#16a34a', color: '#fff', border: 'none', borderRadius: '8px', padding: '8px 12px', fontWeight: 700, cursor: 'pointer' }}
                      >
                        ✓ Accept Order
                      </button>
                      <button
                        type="button"
                        onClick={() => handleStatusChange(o.orderId, 'cancelled')}
                        style={{ flex: 1, background: '#dc2626', color: '#fff', border: 'none', borderRadius: '8px', padding: '8px 12px', fontWeight: 700, cursor: 'pointer' }}
                      >
                        ✕ Reject Order
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
