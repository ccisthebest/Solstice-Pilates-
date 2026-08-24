(function () {
  "use strict";

  // ---------- toasts ----------
  function toast(message, kind) {
    var root = document.getElementById('toastRoot');
    var el = document.createElement('div');
    el.className = 'toast ' + (kind || 'info');
    el.textContent = message;
    root.appendChild(el);
    requestAnimationFrame(function () { el.classList.add('show'); });
    setTimeout(function () {
      el.classList.remove('show');
      setTimeout(function () { el.remove(); }, 250);
    }, 4200);
  }
  window.toast = toast;

  // ---------- cart (persisted in localStorage; falls back to in-memory if unavailable) ----------
  var cart = [];
  try { cart = JSON.parse(localStorage.getItem('solstice_cart') || '[]'); } catch (e) { cart = []; }
  function saveCart() {
    try { localStorage.setItem('solstice_cart', JSON.stringify(cart)); } catch (e) { /* ignore */ }
    renderCartCount();
  }
  function renderCartCount() {
    var count = cart.reduce(function (sum, i) { return sum + i.qty; }, 0);
    document.getElementById('cartCount').textContent = count;
  }
  window.openCart = function () {
    renderCartItems();
    document.getElementById('cartDrawer').classList.add('open');
  };
  window.closeCart = function () {
    document.getElementById('cartDrawer').classList.remove('open');
  };

  var productsById = {};

  function fmtMoney(cents) { return '$' + (cents / 100).toFixed(2); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  function renderCartItems() {
    var el = document.getElementById('cartItems');
    if (cart.length === 0) {
      el.innerHTML = '<p class="lede">Your cart is empty.</p>';
      document.getElementById('cartTotal').textContent = fmtMoney(0);
      return;
    }
    var total = 0;
    el.innerHTML = cart.map(function (item) {
      var p = productsById[item.product_id];
      if (!p) return '';
      var lineTotal = p.price_cents * item.qty;
      total += lineTotal;
      return '<div class="cart-item">' +
        '<span>' + p.emoji + ' ' + esc(p.name) + ' × ' + item.qty + '</span>' +
        '<span class="num">' + fmtMoney(lineTotal) + '</span>' +
        '</div>';
    }).join('');
    document.getElementById('cartTotal').textContent = fmtMoney(total);
  }

  function addToCart(productId) {
    var existing = cart.find(function (i) { return i.product_id === productId; });
    var p = productsById[productId];
    if (existing) existing.qty += 1;
    else cart.push({ product_id: productId, qty: 1 });
    saveCart();
    openCart();
    if (p) toast(p.name + ' added to cart', 'success');
  }

  // ---------- classes ----------
  var classesById = {};
  function loadClasses() {
    var el = document.getElementById('classList');
    el.innerHTML = skeletonRows(4);
    fetch('/api/classes').then(function (r) { return r.json(); }).then(function (classes) {
      classes.forEach(function (c) { classesById[c.id] = c; });
      if (classes.length === 0) { el.innerHTML = '<p class="lede">No upcoming classes scheduled — check back soon.</p>'; return; }
      el.innerHTML = classes.map(function (c) {
        var when = new Date(c.starts_at).toLocaleString('en-AU', {
          timeZone: 'Australia/Perth', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit'
        });
        var full = c.seats_left <= 0;
        var seatsClass = full ? 'low' : (c.seats_left <= 2 ? 'low' : 'ok');
        var seatsText = full ? (c.waitlisted > 0 ? c.waitlisted + ' on waitlist' : 'Full') : c.seats_left + ' seats left';
        return '<div class="class-card">' +
          '<div><h3>' + esc(c.name) + '</h3><p class="class-meta">' + esc(when) + ' · ' + esc(c.instructor) + ' · ' + esc(c.location) + '</p></div>' +
          '<div style="text-align:right;">' +
            '<p class="seats-left ' + seatsClass + '">' + seatsText + '</p>' +
            '<button class="btn ' + (full ? 'btn-ghost' : 'btn-solid') + '" onclick="openBookModal(' + c.id + ')">' + (full ? 'Join waitlist' : 'Book') + '</button>' +
          '</div>' +
        '</div>';
      }).join('');
    }).catch(function () {
      el.innerHTML = '<p class="lede">Could not load classes right now — refresh to try again.</p>';
    });
  }
  function skeletonRows(n) {
    return Array(n).fill('<div class="class-card skeleton"><div><div class="skel-line" style="width:9rem;"></div><div class="skel-line" style="width:14rem;height:.7rem;margin-top:.5rem;"></div></div><div class="skel-line" style="width:5rem;margin-left:auto;"></div></div>').join('');
  }

  var currentBookingClassId = null;
  window.openBookModal = function (id) {
    currentBookingClassId = id;
    var c = classesById[id];
    var full = c.seats_left <= 0;
    var when = new Date(c.starts_at).toLocaleString('en-AU', { timeZone: 'Australia/Perth', weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });
    document.getElementById('bookModalTitle').textContent = c.name;
    document.getElementById('bookModalMeta').textContent = when + ' · ' + c.instructor;
    document.getElementById('bookMsg').innerHTML = '';
    document.getElementById('bookForm').style.display = 'flex';
    document.getElementById('bookSuccess').style.display = 'none';
    document.getElementById('bookForm').dataset.mode = full ? 'waitlist' : 'book';
    document.getElementById('bookSubmitBtn').textContent = full ? 'Join waitlist' : 'Confirm booking';
    if (full) toast("That class is full — you'll join the waitlist instead.", 'info');
    document.getElementById('bookModal').style.display = 'flex';
  };
  window.closeBookModal = function () { document.getElementById('bookModal').style.display = 'none'; };

  document.getElementById('bookForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var mode = e.target.dataset.mode;
    var name = document.getElementById('bName').value;
    var email = document.getElementById('bEmail').value;
    var phone = document.getElementById('bPhone').value;
    var msgEl = document.getElementById('bookMsg');
    var btn = document.getElementById('bookSubmitBtn');
    msgEl.innerHTML = '';
    btn.disabled = true;

    var url = mode === 'waitlist' ? '/api/bookings/waitlist' : '/api/bookings';
    fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ class_id: currentBookingClassId, name: name, email: email, phone: phone })
    }).then(function (r) { return r.json().then(function (data) { return { ok: r.ok, status: r.status, data: data }; }); })
      .then(function (res) {
        btn.disabled = false;
        if (!res.ok) {
          if (res.status === 429) { msgEl.innerHTML = '<div class="msg error">' + res.data.error + '</div>'; return; }
          if (res.data.full) {
            // class filled between opening the modal and submitting — flip to waitlist inline
            e.target.dataset.mode = 'waitlist';
            btn.textContent = 'Join waitlist';
            msgEl.innerHTML = '<div class="msg error">Just missed it — that class filled up. Join the waitlist instead?</div>';
            return;
          }
          msgEl.innerHTML = '<div class="msg error">' + res.data.error + '</div>';
          return;
        }

        document.getElementById('bookForm').style.display = 'none';
        var successEl = document.getElementById('bookSuccess');
        if (mode === 'waitlist') {
          successEl.innerHTML = '<p class="lede">You\'re <strong>#' + res.data.position + '</strong> on the waitlist for ' + esc(classesById[currentBookingClassId].name) + '. We\'ll email ' + esc(email) + ' the moment a spot opens.</p>' +
            '<button class="btn btn-ghost" onclick="closeBookModal()">Close</button>';
          toast('Added to the waitlist', 'success');
        } else {
          successEl.innerHTML = '<p class="lede">Booked! A confirmation has been sent to ' + esc(email) + '.</p>' +
            '<div class="hero-cta">' +
              '<a class="btn btn-ghost" href="/api/bookings/' + res.data.bookingId + '/ics?token=' + res.data.cancelToken + '">Add to calendar</a>' +
              '<a class="btn btn-ghost" href="/cancel-booking.html?token=' + res.data.cancelToken + '">Manage booking</a>' +
            '</div>';
          toast('Booking confirmed', 'success');
        }
        successEl.style.display = 'block';
        loadClasses();
      }).catch(function () {
        btn.disabled = false;
        msgEl.innerHTML = '<div class="msg error">Network error — please try again.</div>';
      });
  });

  // ---------- shop ----------
  function loadProducts() {
    var el = document.getElementById('productGrid');
    fetch('/api/products').then(function (r) { return r.json(); }).then(function (products) {
      products.forEach(function (p) { productsById[p.id] = p; });
      el.innerHTML = products.map(function (p) {
        var soldOut = p.stock_qty <= 0;
        var low = !soldOut && p.stock_qty <= 5;
        return '<div class="product-card">' +
          '<div class="product-emoji">' + p.emoji + '</div>' +
          '<h3>' + esc(p.name) + '</h3>' +
          '<p class="lede">' + esc(p.description) + '</p>' +
          '<p class="product-price num">' + fmtMoney(p.price_cents) + (low ? ' <span class="badge pending">only ' + p.stock_qty + ' left</span>' : '') + '</p>' +
          '<button class="btn btn-solid" ' + (soldOut ? 'disabled' : '') + ' onclick="addToCartUI(' + p.id + ')">' + (soldOut ? 'Sold out' : 'Add to cart') + '</button>' +
        '</div>';
      }).join('');
    });
  }
  window.addToCartUI = function (id) { addToCart(id); };

  document.getElementById('checkoutForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var msgEl = document.getElementById('checkoutMsg');
    var btn = document.getElementById('checkoutBtn');
    if (cart.length === 0) { msgEl.innerHTML = '<div class="msg error">Cart is empty.</div>'; return; }
    btn.disabled = true; btn.textContent = 'Starting checkout…';
    fetch('/api/orders/checkout', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: cart,
        customer: { name: document.getElementById('coName').value, email: document.getElementById('coEmail').value }
      })
    }).then(function (r) { return r.json().then(function (data) { return { ok: r.ok, data: data }; }); })
      .then(function (res) {
        btn.disabled = false; btn.textContent = 'Checkout';
        if (!res.ok) { msgEl.innerHTML = '<div class="msg error">' + res.data.error + '</div>'; return; }
        cart = []; saveCart();
        window.location.href = res.data.checkoutUrl;
      }).catch(function () {
        btn.disabled = false; btn.textContent = 'Checkout';
        msgEl.innerHTML = '<div class="msg error">Network error — please try again.</div>';
      });
  });

  // ---------- contact ----------
  document.getElementById('contactForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var msgEl = document.getElementById('contactMsg');
    var btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true;
    fetch('/api/contact', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: document.getElementById('cName').value,
        email: document.getElementById('cEmail').value,
        message: document.getElementById('cMessage').value
      })
    }).then(function (r) { return r.json().then(function (data) { return { ok: r.ok, data: data }; }); })
      .then(function (res) {
        btn.disabled = false;
        if (!res.ok) { msgEl.innerHTML = '<div class="msg error">' + res.data.error + '</div>'; return; }
        msgEl.innerHTML = '';
        toast("Message sent — we'll reply soon.", 'success');
        document.getElementById('contactForm').reset();
      }).catch(function () {
        btn.disabled = false;
        msgEl.innerHTML = '<div class="msg error">Network error — please try again.</div>';
      });
  });

  renderCartCount();
  loadClasses();
  loadProducts();
})();
