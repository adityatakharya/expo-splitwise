// One screen: link Splitwise, pick a group, send an equal split that you paid. Add `returnUrl` to the server's allowed
// return links, and register the same scheme in your app config.
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Linking, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { getRandomBytes } from 'expo-crypto';
import { equalShares, isSplitwiseError, isSplitwiseInputError, sendExpense, textToHundredths, type Group } from 'expo-splitwise';
import { createSplitwiseLink, isSplitwiseLinkError, type SplitwiseConnection } from 'expo-splitwise/expo';

const splitwise = createSplitwiseLink({
  accountId: 'your-own-user-id',
  serverUrl: 'https://example.com/splitwise/sign-in',
  getHeaders: () => ({ Authorization: 'Bearer your-own-session-token' }),
  returnUrl: 'myapp://splitwise',
});

/** The currency of the amounts typed in this app. Without one, Splitwise picks the currency. */
const CURRENCY_CODE = 'USD';

function sentenceFor(error: unknown): string {
  if (isSplitwiseError(error, 'accessEnded', 'notLinked')) return 'Splitwise is no longer linked. Link it again.';
  if (isSplitwiseError(error, 'refused')) return error.splitwiseReason || 'Splitwise did not accept this.';
  if (isSplitwiseLinkError(error, 'notSignedIn')) return 'Sign in to the app again, then link Splitwise.';
  if (isSplitwiseInputError(error) && error.code === 'badAmount') return 'Enter an amount such as 450 or 450.50.';
  return 'That did not work. Please try again in a moment.';
}

type Bill = { reference: string; date: string; groupId: number; costInHundredths: number };

/** Unique across everyone using the app, because an expense that carries the same reference would be changed. */
const newReference = () => `bill-${Array.from(getRandomBytes(16), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;

function Button({ label, busyLabel, isBusy, onPress }: { label: string; busyLabel?: string; isBusy?: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={isBusy}
      onPress={onPress}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}
    >
      {isBusy ? <ActivityIndicator color="white" /> : null}
      <Text style={styles.buttonText}>{isBusy ? (busyLabel ?? label) : label}</Text>
    </Pressable>
  );
}

export function SplitScreen() {
  const [connection, setConnection] = useState<SplitwiseConnection | null>(null);
  const [isStarting, setIsStarting] = useState(true);
  const [isLinking, setIsLinking] = useState(false);
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [hasLoadFailed, setHasLoadFailed] = useState(false);
  const [groupId, setGroupId] = useState<number | null>(null);
  const [amount, setAmount] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [message, setMessage] = useState('');
  // A bill that Splitwise may already have saved. Until the user settles it, the group and amount stay locked: sending
  // different details with the same reference would change the first bill instead of adding another.
  const [unconfirmedBill, setUnconfirmedBill] = useState<Bill | null>(null);
  const isBillLocked = isSending || unconfirmedBill !== null;

  const showError = useCallback((error: unknown) => {
    setMessage(sentenceFor(error));
    if (isSplitwiseError(error, 'accessEnded', 'notLinked')) setConnection(null);
  }, []);

  const loadGroups = useCallback(async () => {
    setHasLoadFailed(false);
    try {
      setGroups(await splitwise.client().groups.list());
    } catch (error) {
      setHasLoadFailed(true);
      showError(error);
    }
  }, [showError]);

  const showLinked = useCallback(
    (linked: SplitwiseConnection) => {
      setConnection(linked);
      setMessage(`Linked as ${linked.name}`);
      void loadGroups();
    },
    [loadGroups],
  );

  useEffect(() => {
    void splitwise
      .read()
      .then((saved) => {
        if (saved) showLinked(saved);
      })
      .catch(showError)
      .finally(() => setIsStarting(false));
    // The system may close the app while the browser is open; the return link then starts it again.
    const finish = async (url: string | null | undefined) => {
      if (!url) return;
      try {
        const result = await splitwise.finishFromUrl(url);
        if (result?.status === 'linked') showLinked(result.connection);
      } catch (error) {
        showError(error);
      }
    };
    void Linking.getInitialURL().then(finish);
    const subscription = Linking.addEventListener('url', ({ url }) => void finish(url));
    return () => subscription.remove();
  }, [showLinked, showError]);

  function retryGroups() {
    setMessage('');
    void loadGroups();
  }

  async function link() {
    setIsLinking(true);
    setMessage('');
    try {
      const result = await splitwise.link();
      if (result.status === 'linked') showLinked(result.connection);
      if (result.status === 'cancelled') setMessage('Splitwise was not linked.');
      if (result.status === 'failed') setMessage('Splitwise could not be linked. Please try again in a moment.');
    } catch (error) {
      setMessage(sentenceFor(error));
    } finally {
      setIsLinking(false);
    }
  }

  function askToUnlink() {
    Alert.alert('Unlink Splitwise?', 'You will need to link it again to send splits.', [
      { text: 'Not now', style: 'cancel' },
      {
        text: 'Unlink',
        style: 'destructive',
        onPress: () => {
          void splitwise
            .unlink()
            .then(() => {
              setConnection(null);
              setGroups(null);
              setGroupId(null);
              setUnconfirmedBill(null);
              setMessage('Splitwise unlinked');
            })
            .catch(showError);
        },
      },
    ]);
  }

  async function sendBill(payer: SplitwiseConnection, bill: Bill) {
    setIsSending(true);
    setMessage('');
    try {
      const client = splitwise.client();
      const { groupId: billGroupId, costInHundredths, date, reference } = bill;
      const { members } = await client.groups.get(billGroupId);
      const result = await sendExpense(client, {
        reference,
        expense: {
          description: 'Dinner',
          date,
          groupId: billGroupId,
          costInHundredths,
          currencyCode: CURRENCY_CODE,
          shares: equalShares({ costInHundredths, userIds: members.map((member) => member.id), paidByUserId: payer.userId }),
        },
      });
      if (result.status === 'created' || result.status === 'updated') {
        setUnconfirmedBill(null);
        setAmount('');
        setMessage('Split sent');
      }
      if (result.status === 'deleted') {
        setUnconfirmedBill(null);
        setMessage('This split was deleted in Splitwise. Send it again to add it back.');
      }
    } catch (error) {
      if (isSplitwiseError(error) && error.mayHaveBeenApplied) setUnconfirmedBill(bill);
      showError(error);
    } finally {
      setIsSending(false);
    }
  }

  function sendNewBill(payer: SplitwiseConnection, billGroupId: number) {
    try {
      // Many phones' number keys have a comma for the decimal point.
      const costInHundredths = textToHundredths(amount.trim().replace(',', '.'));
      void sendBill(payer, { reference: newReference(), date: new Date().toISOString(), groupId: billGroupId, costInHundredths });
    } catch (error) {
      showError(error);
    }
  }

  function startNewBill() {
    setUnconfirmedBill(null);
    setAmount('');
    setMessage('');
  }

  if (isStarting) return <ActivityIndicator style={styles.screen} />;

  return (
    <KeyboardAvoidingView behavior="padding" style={styles.screen}>
      {message ? <Text>{message}</Text> : null}
      {!connection ? (
        <Button label="Link Splitwise" busyLabel="Linking…" isBusy={isLinking} onPress={() => void link()} />
      ) : (
        <>
          <FlatList
            data={groups ?? []}
            extraData={[groupId, isBillLocked]}
            keyExtractor={(group) => String(group.id)}
            ListEmptyComponent={
              groups ? (
                <Text>No groups yet. Create one in Splitwise.</Text>
              ) : hasLoadFailed ? (
                <Button label="Try again" onPress={retryGroups} />
              ) : (
                <ActivityIndicator />
              )
            }
            renderItem={({ item }) => (
              <Pressable accessibilityRole="button" disabled={isBillLocked} onPress={() => setGroupId(item.id)} style={styles.row}>
                <Text style={item.id === groupId ? styles.selected : null}>{item.name}</Text>
              </Pressable>
            )}
          />
          <TextInput
            editable={!isBillLocked}
            keyboardType="decimal-pad"
            onChangeText={setAmount}
            placeholder="Amount"
            style={styles.input}
            value={amount}
          />
          {unconfirmedBill ? (
            <>
              <Text>This split may already be in Splitwise. Try again to finish it, or check Splitwise before starting a new one.</Text>
              <Button label="Try again" busyLabel="Sending…" isBusy={isSending} onPress={() => void sendBill(connection, unconfirmedBill)} />
              {isSending ? null : <Button label="Start a new bill" onPress={startNewBill} />}
            </>
          ) : groupId !== null ? (
            <Button label="Send split" busyLabel="Sending…" isBusy={isSending} onPress={() => sendNewBill(connection, groupId)} />
          ) : null}
          <Button label="Unlink Splitwise" onPress={askToUnlink} />
        </>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 24, gap: 12, justifyContent: 'center' },
  row: { minHeight: 48, justifyContent: 'center' },
  selected: { fontWeight: '700' },
  input: { minHeight: 48, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12 },
  button: { minHeight: 48, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', borderRadius: 8, backgroundColor: '#333' },
  buttonText: { color: 'white' },
  pressed: { opacity: 0.7 },
});
