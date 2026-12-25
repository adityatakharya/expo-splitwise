// Splitwise's replies with the field names in camelCase. Splitwise documents almost no field as always present, so only
// the ids the SDK checks are required. Fields Splitwise adds later are kept on the objects. Money is Splitwise's own
// decimal text, such as "25.0" or "-5.02".

/** Text that is one of the listed values, or one Splitwise adds later. */
type OpenText<Known extends string> = Known | (string & {});

export type Picture = { small?: string; medium?: string; large?: string };

export type User = {
  id: number;
  firstName?: string;
  lastName?: string | null;
  email?: string;
  registrationStatus?: OpenText<'confirmed' | 'dummy' | 'invited'>;
  picture?: Picture;
  customPicture?: boolean;
};

export type CurrentUser = User & {
  notificationsRead?: string;
  notificationsCount?: number;
  notifications?: Record<string, boolean>;
  defaultCurrency?: string;
  locale?: string;
};

export type Balance = { currencyCode?: string; amount?: string };

export type Debt = { from?: number; to?: number; amount?: string; currencyCode?: string };

export type GroupType = 'home' | 'trip' | 'couple' | 'other' | 'apartment' | 'house';

export type GroupMember = User & { balance?: Balance[] };

export type Group = {
  id: number;
  name?: string;
  groupType?: OpenText<GroupType>;
  updatedAt?: string;
  simplifyByDefault?: boolean;
  members?: GroupMember[];
  originalDebts?: Debt[];
  simplifiedDebts?: Debt[];
  avatar?: { original?: string | null; xxlarge?: string; xlarge?: string; large?: string; medium?: string; small?: string };
  customAvatar?: boolean;
  coverPhoto?: { xxlarge?: string; xlarge?: string };
  inviteLink?: string;
};

export type GroupWithMembers = Group & { members: GroupMember[] };

export type Friend = User & {
  groups?: { groupId?: number; balance?: Balance[] }[];
  balance?: Balance[];
  updatedAt?: string;
};

export type CommentUser = { id?: number; firstName?: string; lastName?: string | null; picture?: { medium?: string } };

export type Comment = {
  id: number;
  content?: string;
  commentType?: OpenText<'System' | 'User'>;
  relationType?: OpenText<'ExpenseComment'>;
  relationId?: number;
  createdAt?: string;
  deletedAt?: string | null;
  user?: CommentUser;
};

export type RepeatInterval = 'never' | 'weekly' | 'fortnightly' | 'monthly' | 'yearly';

export type Share = { user?: CommentUser; userId?: number; paidShare?: string; owedShare?: string; netBalance?: string };

export type Expense = {
  id: number;
  groupId?: number | null;
  friendshipId?: number | null;
  expenseBundleId?: number | null;
  description?: string;
  details?: string | null;
  cost?: string;
  currencyCode?: string;
  categoryId?: number;
  category?: { id?: number; name?: string };
  date?: string;
  repeats?: boolean;
  repeatInterval?: OpenText<RepeatInterval> | null;
  emailReminder?: boolean;
  emailReminderInAdvance?: number | null;
  nextRepeat?: string | null;
  commentsCount?: number;
  payment?: boolean;
  transactionConfirmed?: boolean;
  repayments?: { from?: number; to?: number; amount?: string }[];
  createdAt?: string;
  createdBy?: User | null;
  updatedAt?: string;
  updatedBy?: User | null;
  deletedAt?: string | null;
  deletedBy?: User | null;
  receipt?: { large?: string | null; original?: string | null };
  users?: Share[];
  comments?: Comment[];
};

export type Notification = {
  id: number;
  /** See notificationTypeNames. Splitwise may add numbers at any time. */
  type?: number;
  createdAt?: string;
  createdBy?: number;
  source?: { type?: string; id?: number; url?: string | null } | null;
  imageUrl?: string;
  imageShape?: OpenText<'square' | 'circle'>;
  /** May contain the HTML tags strong, strike, small, br and font. */
  content?: string;
};

export type Currency = { currencyCode: string; unit?: string };

export type Category = {
  id: number;
  name?: string;
  icon?: string;
  iconTypes?: { slim?: { small?: string; large?: string }; square?: { large?: string; xlarge?: string } };
};

export type ParentCategory = Category & { subcategories?: Category[] };
