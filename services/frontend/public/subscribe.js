import { backend, confirmPayment, el, setMessage, showLoadError } from './store.js';
import { formatPrice, isCardNumber, isEmail } from './format.js';
import { subscribeToPlan } from './flows.js';

const plansBox = document.getElementById('plans');
const form = document.getElementById('subscribe-form');
const joinButton = document.getElementById('join-button');
const result = document.getElementById('result');

const LABELS = {
  none: 'no subscription',
  pending: 'pending',
  active: 'active',
  payment_failed: 'payment failed',
  canceled: 'canceled',
};

function planOption(plan, index) {
  return el('label', { class: 'plan' },
    el('input', { type: 'radio', name: 'plan', value: plan.plan_id, checked: index === 0, required: true }),
    el('span', { class: 'plan-name' }, plan.name ?? plan.plan_id),
    el('span', { class: 'price' }, `${formatPrice(plan.price_cents)} / ${plan.interval}`),
  );
}

async function loadPlans() {
  plansBox.setAttribute('aria-busy', 'true');
  try {
    const plans = await backend('GET', '/plans');
    joinButton.disabled = plans.length === 0;
    plansBox.replaceChildren(
      plans.length
        ? el('div', { class: 'plans', role: 'radiogroup', 'aria-label': 'Plans' }, plans.map(planOption))
        : el('p', { class: 'empty' }, 'No plans are open for sign-up right now.'),
    );
  } catch (err) {
    joinButton.disabled = true;
    showLoadError(plansBox, err, loadPlans);
  } finally {
    plansBox.removeAttribute('aria-busy');
  }
}

function showStatus(sub) {
  result.replaceChildren(
    el('p', {}, 'Membership for ', el('strong', {}, sub.customer_email), ' ',
      el('span', { class: `badge badge-${sub.status}` }, LABELS[sub.status] ?? sub.status)),
  );
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const email = form.email.value.trim();
  const card = form.card.value.trim();
  const planId = plansBox.querySelector('input[name="plan"]:checked')?.value;
  if (!planId) return setMessage(result, 'error', 'Pick a plan first.');
  if (!isEmail(email)) return setMessage(result, 'error', 'Enter a valid email address.');
  if (!isCardNumber(card)) return setMessage(result, 'error', 'Enter a 16-digit card number.');

  joinButton.disabled = true;
  joinButton.textContent = 'Subscribing…';
  try {
    const { subscription: final } = await subscribeToPlan({ backend, confirmPayment },
      { email, planId, card, onStatus: showStatus });
    form.card.value = '';

    if (final.status === 'active') {
      result.append(el('div', { class: 'notice notice-success', role: 'status' },
        el('p', { class: 'notice-title' }, 'Welcome to Pinecone membership'),
        el('p', {}, `Your ${final.plan_id} plan is active.`),
      ));
    } else if (final.status === 'pending') {
      result.append(el('div', { class: 'notice notice-info', role: 'status' },
        el('p', { class: 'notice-title' }, 'Still waiting for the payment result'),
        el('p', {}, 'Your membership is not active yet. Check back in a minute before trying again.'),
      ));
    } else {
      result.append(el('div', { class: 'notice notice-error', role: 'alert' },
        el('p', { class: 'notice-title' }, 'Membership not active'),
        el('p', {}, 'The payment did not go through. Try another card.'),
      ));
    }
  } catch (err) {
    setMessage(result, 'error', 'Subscription did not complete', err.message);
  } finally {
    joinButton.textContent = 'Subscribe';
    joinButton.disabled = false;
  }
});

loadPlans();
