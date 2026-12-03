import { useContext, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { toast } from 'react-toastify';
import { ShopContext } from '../context/ShopContext';
import Title from '../components/Title';
import CartTotal from '../components/CartTotal';
import {
  assets,
  PlaceOrderIcon1,
  PlaceOrderIcon2,
  PlaceOrderIcon3,
  PlaceOrderIcon4,
  PlaceOrderIcon5,
  PlaceOrderIcon6,
  PlaceOrderIcon7,
  PlaceOrderIcon8,
  PlaceOrderIcon9,
  PlaceOrderIcon10,
  PlaceOrderIcon11,
  PlaceOrderIcon12,
  PlaceOrderIcon13,
  PlaceOrderIcon14,
  PlaceOrderIcon15,
} from '../assets/assets';

const inputClass =
  'w-full border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 rounded-lg px-4 py-2.5 text-sm placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-black dark:focus:ring-white transition-all';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const validateAddress = (data) => {
  const errs = {};
  if (data.firstName.trim().length < 2) errs.firstName = 'First name must be at least 2 characters.';
  if (data.lastName.trim().length < 2) errs.lastName = 'Last name must be at least 2 characters.';
  if (!EMAIL_REGEX.test(data.email.trim())) errs.email = 'Enter a valid email address.';
  if (data.street.trim().length < 3) errs.street = 'Enter a valid street address.';
  if (data.city.trim().length < 2) errs.city = 'City is required.';
  if (data.state.trim().length < 2) errs.state = 'State is required.';
  if (data.country.trim().length < 2) errs.country = 'Country is required.';
  if (!/^\d{5,10}$/.test(data.zipcode.trim())) errs.zipcode = 'Zip code must be 5 to 10 digits.';
  if (!/^\d{10}$/.test(data.phone.trim())) errs.phone = 'Enter a valid 10-digit phone number.';
  return errs;
};

const newIdempotencyKey = () =>
  window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;

const PlaceOrder = () => {
  const [method, setMethod] = useState('cod');
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState({});
  const {
    navigate,
    backendUrl,
    token,
    cartItems,
    setCartItems,
    getCartAmount,
    delivery_fee,
    products,
  } = useContext(ShopContext);
  const [formData, setFormData] = useState({
    firstName: '',
    lastName: '',
    email: '',
    street: '',
    city: '',
    state: '',
    zipcode: '',
    country: '',
    phone: '',
  });
  const idempotencyKeyRef = useRef(newIdempotencyKey());

  useEffect(() => {
    idempotencyKeyRef.current = newIdempotencyKey();
  }, [cartItems, method]);

  const onChangeHandler = (event) => {
    const { name } = event.target;
    let { value } = event.target;

    if (name === 'phone') {
      value = value.replace(/\D/g, '').slice(0, 10);
    } else if (name === 'zipcode') {
      value = value.replace(/\D/g, '').slice(0, 10);
    }

    setFormData((data) => ({ ...data, [name]: value }));
    if (errors[name]) {
      setErrors((prev) => ({ ...prev, [name]: '' }));
    }
  };

  const initPay = (order, dbOrderId) => {
    const options = {
      key: import.meta.env.VITE_RAZORPAY_KEY_ID,
      amount: order.amount,
      currency: order.currency,
      name: 'Order Payment',
      description: 'Order Payment',
      order_id: order.id,
      receipt: order.receipt,
      handler: async (response) => {
        try {
          if (!backendUrl) {
            toast.error('Backend URL is not configured.');
            return;
          }
          const apiBase = backendUrl.replace(/\/+$/, '');

          const payload = {
            razorpay_order_id: response.razorpay_order_id,
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_signature: response.razorpay_signature,
            orderId: dbOrderId,
          };

          const pollVerify = async (attempt = 0) => {
            const verifyRes = await axios.post(`${apiBase}/api/order/verifyRazorpay`, payload, {
              headers: { token },
              validateStatus: (status) => status !== 401,
            });

            if (verifyRes.status === 202) {
              if (attempt >= 5) {
                toast.info('Payment is processing. Check your orders in a moment.');
                navigate('/orders');
                return;
              }
              setTimeout(() => pollVerify(attempt + 1), 2000);
              return;
            }

            if (verifyRes.data.success) {
              setCartItems({});
              navigate('/orders');
            } else {
              toast.error(verifyRes.data.message || 'Payment verification failed.');
            }
          };

          await pollVerify();
        } catch (error) {
          console.warn(error);
          toast.error(error?.response?.data?.message || error.message || 'Verification failed.');
        }
      },
    };
    const rzp = new window.Razorpay(options);
    rzp.on('payment.failed', (response) => {
      console.warn(response);
      toast.error('Payment failed. Please try again.');
    });
    rzp.open();
  };

  const onSubmitHandler = async (event) => {
    event.preventDefault();
    if (submitting) return;

    const formErrors = validateAddress(formData);
    if (Object.keys(formErrors).length > 0) {
      setErrors(formErrors);
      toast.error(Object.values(formErrors)[0]);
      return;
    }

    try {
      const orderItems = [];

      for (const items in cartItems) {
        for (const item in cartItems[items]) {
          if (cartItems[items][item] > 0) {
            const itemInfo = structuredClone(products.find((product) => product._id === items));
            if (itemInfo) {
              itemInfo.size = item;
              itemInfo.quantity = cartItems[items][item];
              orderItems.push(itemInfo);
            }
          }
        }
      }

      if (!token) {
        toast.error('Please log in to place your order.');
        navigate('/login');
        return;
      }

      if (!orderItems.length) {
        toast.error('Your cart is empty.');
        return;
      }

      const trimmedAddress = {
        firstName: formData.firstName.trim(),
        lastName: formData.lastName.trim(),
        email: formData.email.trim().toLowerCase(),
        street: formData.street.trim(),
        city: formData.city.trim(),
        state: formData.state.trim(),
        zipcode: formData.zipcode.trim(),
        country: formData.country.trim(),
        phone: formData.phone.trim(),
      };

      const orderData = {
        address: trimmedAddress,
        items: orderItems,
        amount: getCartAmount() + delivery_fee,
      };

      const idempotencyKey = idempotencyKeyRef.current;
      const apiBase = backendUrl ? backendUrl.replace(/\/+$/, '') : '';
      if (!apiBase) {
        toast.error('Backend URL is not configured.');
        return;
      }

      setSubmitting(true);

      switch (method) {
        case 'cod': {
          const response = await axios.post(`${apiBase}/api/order/place`, orderData, {
            headers: { token, 'idempotency-key': idempotencyKey },
          });

          if (response.data.success) {
            idempotencyKeyRef.current = newIdempotencyKey();
            setCartItems({});
            navigate('/orders');
          } else {
            toast.error(response.data.message);
          }
          break;
        }

        case 'stripe': {
          const responseStripe = await axios.post(`${apiBase}/api/order/stripe`, orderData, {
            headers: { token, 'idempotency-key': idempotencyKey },
          });

          if (responseStripe.data.success) {
            const { session_url } = responseStripe.data;
            if (typeof session_url === 'string' && session_url.startsWith('https://')) {
              window.location.replace(session_url);
            } else {
              toast.error('Invalid checkout redirect URL.');
            }
          } else {
            toast.error(responseStripe.data.message);
          }
          break;
        }

        case 'razorpay': {
          const responseRazorpay = await axios.post(`${apiBase}/api/order/razorpay`, orderData, {
            headers: { token, 'idempotency-key': idempotencyKey },
          });
          if (responseRazorpay.data.success) {
            initPay(responseRazorpay.data.order, responseRazorpay.data.orderId);
          } else {
            toast.error(responseRazorpay.data.message);
          }
          break;
        }

        default:
          break;
      }
    } catch (error) {
      console.warn(error);
      toast.error(error?.response?.data?.message || error.message || 'Something went wrong.');
    } finally {
      setSubmitting(false);
    }
  };

  const fieldError = (name) =>
    errors[name] ? <p className="text-xs text-red-500 mt-1">{errors[name]}</p> : null;

  return (
    <form
      onSubmit={onSubmitHandler}
      noValidate
      className="flex flex-col sm:flex-row justify-between gap-4 pt-5 sm:pt-14 min-h-[80vh] border-t border-gray-100 dark:border-gray-800"
    >
      {/* Left: Delivery Info */}
      <div className="flex flex-col gap-3 w-full sm:max-w-120">
        <div className="text-2xl my-3">
          <Title text1={'DELIVERY'} text2={'INFORMATION'} />
        </div>

        {/* Name row */}
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="w-full">
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 dark:text-gray-500">
                <PlaceOrderIcon1 className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" />
              </span>
              <input
                required
                maxLength={60}
                onChange={onChangeHandler}
                name="firstName"
                value={formData.firstName}
                type="text"
                placeholder="First name"
                className={`${inputClass} pl-10 ${errors.firstName ? 'border-red-400' : ''}`}
              />
            </div>
            {fieldError('firstName')}
          </div>
          <div className="w-full">
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 dark:text-gray-500">
                <PlaceOrderIcon2 className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" />
              </span>
              <input
                required
                maxLength={60}
                onChange={onChangeHandler}
                name="lastName"
                value={formData.lastName}
                type="text"
                placeholder="Last name"
                className={`${inputClass} pl-10 ${errors.lastName ? 'border-red-400' : ''}`}
              />
            </div>
            {fieldError('lastName')}
          </div>
        </div>

        {/* Email */}
        <div>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 dark:text-gray-500">
              <PlaceOrderIcon3 className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" />
            </span>
            <input
              required
              maxLength={254}
              onChange={onChangeHandler}
              name="email"
              value={formData.email}
              type="email"
              placeholder="Email address"
              className={`${inputClass} pl-10 ${errors.email ? 'border-red-400' : ''}`}
            />
          </div>
          {fieldError('email')}
        </div>

        {/* Street */}
        <div>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 dark:text-gray-500">
              <PlaceOrderIcon4 className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" />
            </span>
            <input
              required
              maxLength={200}
              onChange={onChangeHandler}
              name="street"
              value={formData.street}
              type="text"
              placeholder="Street Address"
              className={`${inputClass} pl-10 ${errors.street ? 'border-red-400' : ''}`}
            />
          </div>
          {fieldError('street')}
        </div>

        {/* City / State */}
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="w-full">
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 dark:text-gray-500">
                <PlaceOrderIcon5 className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" />
              </span>
              <input
                required
                maxLength={80}
                onChange={onChangeHandler}
                name="city"
                value={formData.city}
                type="text"
                placeholder="City"
                className={`${inputClass} pl-10 ${errors.city ? 'border-red-400' : ''}`}
              />
            </div>
            {fieldError('city')}
          </div>
          <div className="w-full">
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 dark:text-gray-500">
                <PlaceOrderIcon6 className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" />
              </span>
              <input
                required
                maxLength={80}
                onChange={onChangeHandler}
                name="state"
                value={formData.state}
                type="text"
                placeholder="State"
                className={`${inputClass} pl-10 ${errors.state ? 'border-red-400' : ''}`}
              />
            </div>
            {fieldError('state')}
          </div>
        </div>

        {/* Zip / Country */}
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="w-full">
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 dark:text-gray-500">
                <PlaceOrderIcon7 className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" />
              </span>
              <input
                required
                onChange={onChangeHandler}
                name="zipcode"
                value={formData.zipcode}
                type="text"
                inputMode="numeric"
                maxLength={10}
                placeholder="Zip Code"
                className={`${inputClass} pl-10 ${errors.zipcode ? 'border-red-400' : ''}`}
              />
            </div>
            {fieldError('zipcode')}
          </div>
          <div className="w-full">
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 dark:text-gray-500">
                <PlaceOrderIcon8 className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" />
              </span>
              <input
                required
                maxLength={80}
                onChange={onChangeHandler}
                name="country"
                value={formData.country}
                type="text"
                placeholder="Country"
                className={`${inputClass} pl-10 ${errors.country ? 'border-red-400' : ''}`}
              />
            </div>
            {fieldError('country')}
          </div>
        </div>

        {/* Phone */}
        <div>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 dark:text-gray-500">
              <PlaceOrderIcon9 className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" />
            </span>
            <input
              required
              onChange={onChangeHandler}
              name="phone"
              value={formData.phone}
              type="tel"
              inputMode="numeric"
              maxLength={10}
              placeholder="10-digit Phone Number"
              className={`${inputClass} pl-10 ${errors.phone ? 'border-red-400' : ''}`}
            />
          </div>
          {fieldError('phone')}
        </div>

        <div
          onClick={() => navigate('/cart')}
          className=" mt-4 px-6 py-2.5 flex items-center gap-2 cursor-pointer text-gray-500 hover:text-gray-600"
        >
          <PlaceOrderIcon10
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={2}
            stroke="currentColor"
            className="w-5 h-5"
          />

          <span className="text-sm font-medium">Update Products</span>
        </div>
      </div>

      {/* Right: Summary + Payment */}
      <div className="mt-8">
        <div className="mt-8 min-w-80">
          <CartTotal />
        </div>

        <div className="mt-12">
          <Title text1={'PAYMENT'} text2={'METHOD'} />

          <div className="flex gap-3 flex-col lg:flex-row mt-4">
            {/* Stripe */}
            <div
              onClick={() => setMethod('stripe')}
              className={`flex items-center gap-3 border p-2 px-3 cursor-pointer transition-all duration-150
                ${method === 'stripe' ? 'border-black bg-gray-50 dark:border-white dark:bg-gray-900' : 'border-gray-300 dark:border-gray-700 hover:border-gray-400 dark:hover:border-gray-500'}`}
            >
              <span
                className={`min-w-3.5 h-3.5 border rounded-full transition-colors flex-shrink-0
                ${method === 'stripe' ? 'bg-black border-black dark:bg-white dark:border-white' : 'border-gray-300 dark:border-gray-600'}`}
              />
              <img src={assets.stripe_logo} alt="Stripe" className="h-5 mx-4" />
            </div>

            {/* Razorpay */}
            <div
              onClick={() => setMethod('razorpay')}
              className={`flex items-center gap-3 border p-2 px-3 cursor-pointer transition-all duration-150
                ${method === 'razorpay' ? 'border-black bg-gray-50 dark:border-white dark:bg-gray-900' : 'border-gray-300 dark:border-gray-700 hover:border-gray-400 dark:hover:border-gray-500'}`}
            >
              <span
                className={`min-w-3.5 h-3.5 border rounded-full transition-colors flex-shrink-0
                ${method === 'razorpay' ? 'bg-black border-black dark:bg-white dark:border-white' : 'border-gray-300 dark:border-gray-600'}`}
              />
              <img src={assets.razorpay_logo} alt="Razorpay" className="h-5 mx-4" />
            </div>

            {/* COD */}
            <div
              onClick={() => setMethod('cod')}
              className={`flex items-center gap-3 border p-2 px-3 cursor-pointer transition-all duration-150
                ${method === 'cod' ? 'border-black bg-gray-50 dark:border-white dark:bg-gray-900' : 'border-gray-300 dark:border-gray-700 hover:border-gray-400 dark:hover:border-gray-500'}`}
            >
              <span
                className={`min-w-3.5 h-3.5 border rounded-full transition-colors flex-shrink-0
                ${method === 'cod' ? 'bg-black border-black dark:bg-white dark:border-white' : 'border-gray-300 dark:border-gray-600'}`}
              />
              <div className="flex items-center gap-2 mx-4">
                <PlaceOrderIcon11
                  className="w-4 h-4 text-gray-500 dark:text-gray-400"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                />
                <p className="text-gray-500 dark:text-gray-400 text-sm font-medium">
                  CASH ON DELIVERY
                </p>
              </div>
            </div>
          </div>

          {/* Selected method info */}
          {method === 'cod' && (
            <p className="mt-3 text-xs text-gray-400 dark:text-gray-500 flex items-center gap-1.5">
              <PlaceOrderIcon12 className="w-3.5 h-3.5 text-green-500" fill="currentColor" viewBox="0 0 20 20" />
              Pay when your order arrives. No advance payment needed.
            </p>
          )}
          {method === 'stripe' && (
            <p className="mt-3 text-xs text-gray-400 dark:text-gray-500 flex items-center gap-1.5">
              <PlaceOrderIcon13 className="w-3.5 h-3.5 text-green-500" fill="currentColor" viewBox="0 0 20 20" />
              Secured by Stripe. Your card details are never stored.
            </p>
          )}
          {method === 'razorpay' && (
            <p className="mt-3 text-xs text-gray-400 dark:text-gray-500 flex items-center gap-1.5">
              <PlaceOrderIcon14 className="w-3.5 h-3.5 text-green-500" fill="currentColor" viewBox="0 0 20 20" />
              Secured by Razorpay. UPI, cards, and wallets accepted.
            </p>
          )}

          <div className="w-full text-end mt-8">
            <button
              type="submit"
              disabled={submitting}
              className="bg-black text-white dark:bg-white dark:text-gray-900 dark:hover:bg-gray-100 px-16 py-3 text-sm hover:bg-gray-800 active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed transition-all duration-150 flex items-center gap-2 ml-auto"
            >
              <PlaceOrderIcon15 className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" />
              {submitting ? 'PROCESSING...' : 'PLACE ORDER'}
            </button>
          </div>
        </div>
      </div>
    </form>
  );
};

export default PlaceOrder;
