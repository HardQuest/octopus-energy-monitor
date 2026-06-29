// Client for Octopus's Kraken GraphQL API (https://api.octopus.energy/v1/graphql/).
// Used to read SUBMITTED meter readings, which the REST consumption API does not expose.
// Auth: exchange the API key for a short-lived Kraken token, then send it as `Authorization`.

const GRAPHQL = 'https://api.octopus.energy/v1/graphql/';

let tokenCache = { token: null, exp: 0 };

async function gql(query, variables, token) {
  const res = await fetch(GRAPHQL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: token } : {}),
    },
    body: JSON.stringify({ query, variables }),
  });
  const j = await res.json().catch(() => ({}));
  if (j.errors) throw new Error('GraphQL: ' + j.errors.map((e) => e.message).join('; '));
  if (!res.ok) throw new Error(`GraphQL HTTP ${res.status}`);
  return j.data;
}

export async function getToken(apiKey) {
  if (tokenCache.token && Date.now() < tokenCache.exp) return tokenCache.token;
  const data = await gql(
    `mutation($k:String!){ obtainKrakenToken(input:{ APIKey:$k }){ token } }`,
    { k: apiKey },
  );
  const token = data.obtainKrakenToken.token;
  tokenCache = { token, exp: Date.now() + 50 * 60 * 1000 }; // tokens last ~1h; refresh at 50m
  return token;
}

// Returns account balance (£) and direct-debit info. balance > 0 = in credit.
export async function getBillingInfo({ apiKey, accountNumber }) {
  const token = await getToken(apiKey);

  let account;
  try {
    const data = await gql(`query($a:String!){
      account(accountNumber:$a){
        balance
        directDebitInstructions(first:1){
          edges{ node{ paymentDay originalAmount status } }
        }
      }
    }`, { a: accountNumber }, token);
    account = data?.account || {};
  } catch {
    // directDebitInstructions may not exist on all accounts — fall back to balance only
    const data = await gql(`query($a:String!){ account(accountNumber:$a){ balance } }`,
      { a: accountNumber }, token);
    account = data?.account || {};
  }

  const balancePence = account.balance ?? null;
  const dd = account.directDebitInstructions?.edges?.[0]?.node ?? null;

  let directDebit = null;
  if (dd) {
    const today = new Date();
    const day = Number(dd.paymentDay);
    let next = new Date(today.getFullYear(), today.getMonth(), day);
    if (next <= today) next = new Date(today.getFullYear(), today.getMonth() + 1, day);
    directDebit = {
      paymentDay: day,
      amount: dd.originalAmount != null ? dd.originalAmount / 100 : null,
      status: dd.status,
      nextDate: next.toISOString().slice(0, 10),
    };
  }

  return {
    balance: balancePence != null ? balancePence / 100 : null,
    directDebit,
  };
}

// Returns submitted readings for a fuel, ascending by date, deduped across agreements:
//   [{ readAt, source, value }]   value = sum of all registers (handles Economy-7 etc.)
export async function getReadings({ apiKey, accountNumber, fuel, first = 36 }) {
  const token = await getToken(apiKey);
  const isGas = fuel === 'gas';
  const agr = isGas ? 'gasAgreements' : 'electricityAgreements';
  const idField = isGas ? 'mprn' : 'mpan';

  const query = `query($a:String!){
    account(accountNumber:$a){
      ${agr}{
        meterPoint{
          ${idField}
          meters{
            serialNumber
            readings(first:${first}){
              edges{ node{ readAt readingSource registers{ value } } }
            }
          }
        }
      }
    }
  }`;

  const data = await gql(query, { a: accountNumber }, token);
  const agreements = (data.account && data.account[agr]) || [];

  const seen = new Map(); // key serial|readAt → reading (dedupes overlapping agreements)
  for (const ag of agreements) {
    const mp = ag.meterPoint;
    if (!mp) continue;
    for (const m of mp.meters || []) {
      for (const edge of m.readings.edges || []) {
        const n = edge.node;
        const value = (n.registers || []).reduce((s, r) => s + parseFloat(r.value || 0), 0);
        seen.set(`${m.serialNumber}|${n.readAt}`, { readAt: n.readAt, source: n.readingSource, value });
      }
    }
  }
  return [...seen.values()].sort((a, b) => Date.parse(a.readAt) - Date.parse(b.readAt));
}
