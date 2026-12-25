/** What each notification `type` number means, as Splitwise documents it. New numbers may appear without warning. */
export const notificationTypeNames: Readonly<Record<number, string | undefined>> = {
  0: 'expenseAdded',
  1: 'expenseUpdated',
  2: 'expenseDeleted',
  3: 'commentAdded',
  4: 'addedToGroup',
  5: 'removedFromGroup',
  6: 'groupDeleted',
  7: 'groupSettingsChanged',
  8: 'addedAsFriend',
  9: 'removedAsFriend',
  10: 'news',
  11: 'debtSimplification',
  12: 'groupUndeleted',
  13: 'expenseUndeleted',
  14: 'groupCurrencyConversion',
  15: 'friendCurrencyConversion',
};
