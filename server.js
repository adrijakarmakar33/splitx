import express from "express";
import mongoose from "mongoose";
import cron from "node-cron";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";

// =======================================================
// CONFIG
// =======================================================
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CONFIG = {
  DB: "mongodb+srv://splitxUser:splitx123@cluster0.uxvxf5j.mongodb.net/splitx?retryWrites=true&w=majority",
  PORT: 4000,
};

// =======================================================
// DATABASE CONNECTION
// =======================================================
(async () => {
  try {
    await mongoose.connect(CONFIG.DB);
    console.log("✅ MongoDB connected successfully");
  } catch (err) {
    console.error("❌ Failed to connect MongoDB:", err.message);
    process.exit(1);
  }
})();

// =======================================================
// MONGOOSE SCHEMAS
// =======================================================
const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  email: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    lowercase: true,
  },
});

const groupSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  members: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
});

const expenseSchema = new mongoose.Schema({
  groupId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Group",
    required: true,
  },
  description: { type: String, required: true, trim: true },
  amount: { type: Number, required: true, min: 0.01 },
  paidBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true,
  },
  splitBetween: [
    { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  ],
  createdAt: { type: Date, default: Date.now },
});

const transactionSchema = new mongoose.Schema({
  groupId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Group",
    required: true,
  },
  payer: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  receiver: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  amount: { type: Number, required: true, min: 0.01 },
  date: { type: Date, default: Date.now },
});

const User = mongoose.model("User", userSchema);
const Group = mongoose.model("Group", groupSchema);
const Expense = mongoose.model("Expense", expenseSchema);
const Transaction = mongoose.model("Transaction", transactionSchema);

// =======================================================
// EXPRESS APP
// =======================================================
const app = express();

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(__dirname)); // Serve static files like index.html

// =======================================================
// HELPERS
// =======================================================
function slugify(value) {
  return String(value)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

async function upsertUserByNameOrEmail({ name, email }) {
  const finalEmail = email || `${slugify(name)}@splitx.local`;
  let user = await User.findOne({ email: finalEmail });
  if (!user) {
    user = new User({ name, email: finalEmail });
    await user.save();
  }
  return user;
}

async function resolveMemberIdentifiers(members) {
  // Accepts: array of ObjectIds (as strings), names, or objects { name, email }
  const ids = [];
  for (const m of members || []) {
    if (mongoose.Types.ObjectId.isValid(m)) {
      ids.push(m);
    } else if (typeof m === "string") {
      const user = await upsertUserByNameOrEmail({ name: m });
      ids.push(user._id);
    } else if (m && typeof m === "object") {
      const user = await upsertUserByNameOrEmail({ name: m.name, email: m.email });
      ids.push(user._id);
    }
  }
  return ids;
}

// =======================================================
// ROUTES
// =======================================================

// Serve the main HTML file
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// ----------------------- Users ------------------------
app.post("/users", async (req, res, next) => {
  try {
    const { name, email } = req.body || {};
    if (!name || !email) {
      const err = new Error("Name and email are required");
      err.statusCode = 400;
      throw err;
    }
    const user = new User({ name, email });
    await user.save();
    res.status(201).json(user);
  } catch (err) {
    err.statusCode = err.statusCode || 400;
    next(err);
  }
});

app.get("/users", async (req, res, next) => {
  try {
    const users = await User.find();
    res.json(users);
  } catch (err) {
    next(err);
  }
});

// ----------------------- Groups ------------------------
app.post("/groups", async (req, res, next) => {
  try {
    const { name, members } = req.body || {};
    if (!name) {
      const err = new Error("Group name is required");
      err.statusCode = 400;
      throw err;
    }

    const memberIds = await resolveMemberIdentifiers(members || []);
    const group = new Group({ name, members: memberIds });
    await group.save();
    const populated = await Group.findById(group._id).populate("members");
    res.status(201).json(populated);
  } catch (err) {
    err.statusCode = err.statusCode || 400;
    next(err);
  }
});

app.put("/groups/:id/members", async (req, res, next) => {
  try {
    const { id } = req.params;
    const { member } = req.body || {};
    if (!member) {
      const err = new Error("Member is required");
      err.statusCode = 400;
      throw err;
    }
    const group = await Group.findById(id);
    if (!group) {
      const err = new Error("Group not found");
      err.statusCode = 404;
      throw err;
    }
    const [memberId] = await resolveMemberIdentifiers([member]);
    if (!group.members.some((m) => m.toString() === String(memberId))) {
      group.members.push(memberId);
      await group.save();
    }
    const populated = await Group.findById(id).populate("members");
    res.json(populated);
  } catch (err) {
    next(err);
  }
});

app.get("/groups", async (req, res, next) => {
  try {
    const groups = await Group.find().populate("members");
    res.json(groups);
  } catch (err) {
    next(err);
  }
});

app.get("/groups/:id", async (req, res, next) => {
  try {
    const group = await Group.findById(req.params.id).populate("members");
    if (!group) {
      const err = new Error("Group not found");
      err.statusCode = 404;
      return next(err);
    }
    res.json(group);
  } catch (err) {
    next(err);
  }
});

app.delete("/groups/:id", async (req, res, next) => {
  try {
    const { id } = req.params;
    const group = await Group.findByIdAndDelete(id);

    if (!group) {
      const err = new Error("Group not found");
      err.statusCode = 404;
      return next(err);
    }

    await Expense.deleteMany({ groupId: id });
    await Transaction.deleteMany({ groupId: id });

    res.status(200).json({ message: "Group and associated expenses/transactions deleted successfully." });
  } catch (err) {
    next(err);
  }
});

// ----------------------- Expenses ------------------------
app.post("/expenses", async (req, res, next) => {
  try {
    const { groupId, description, amount, paidBy, splitBetween } = req.body || {};
    if (!groupId || !description || !amount || !paidBy) {
      const err = new Error("groupId, description, amount, and paidBy are required");
      err.statusCode = 400;
      throw err;
    }
    const group = await Group.findById(groupId).populate("members");
    if (!group) {
      const err = new Error("Group not found");
      err.statusCode = 404;
      throw err;
    }
    const finalSplitBetween = Array.isArray(splitBetween) && splitBetween.length > 0
      ? splitBetween
      : group.members.map((m) => m._id);

    const expense = new Expense({ groupId, description, amount, paidBy, splitBetween: finalSplitBetween });
    await expense.save();
    res.status(201).json(expense);
  } catch (err) {
    err.statusCode = err.statusCode || 400;
    next(err);
  }
});

app.get("/groups/:id/expenses", async (req, res, next) => {
  try {
    const expenses = await Expense.find({ groupId: req.params.id });
    res.json(expenses);
  } catch (err) {
    next(err);
  }
});

app.delete("/expenses/:id", async (req, res, next) => {
  try {
    const { id } = req.params;
    const expense = await Expense.findByIdAndDelete(id);
    if (!expense) {
      const err = new Error("Expense not found");
      err.statusCode = 404;
      throw err;
    }
    res.json({ message: "Expense deleted" });
  } catch (err) {
    next(err);
  }
});

// ----------------------- Transactions ------------------------
app.post("/transactions", async (req, res, next) => {
  try {
    const { groupId, payer, receiver, amount } = req.body || {};
    if (!groupId || !payer || !receiver || !amount) {
      const err = new Error("groupId, payer, receiver, and amount are required");
      err.statusCode = 400;
      throw err;
    }

    const group = await Group.findById(groupId).populate("members");
    if (!group) {
      const err = new Error("Group not found");
      err.statusCode = 404;
      throw err;
    }

    // Resolve payer/receiver (accept id or name)
    const resolveMember = (val) => {
      if (mongoose.Types.ObjectId.isValid(val)) return val;
      const found = group.members.find((m) => m.name === val);
      return found?._id;
    };

    const payerId = resolveMember(payer);
    const receiverId = resolveMember(receiver);

    if (!payerId || !receiverId) {
      const err = new Error("Payer or receiver not found in group members");
      err.statusCode = 400;
      throw err;
    }

    const tx = new Transaction({ groupId, payer: payerId, receiver: receiverId, amount });
    await tx.save();
    res.status(201).json(tx);
  } catch (err) {
    next(err);
  }
});

app.get("/groups/:id/transactions", async (req, res, next) => {
  try {
    const txs = await Transaction.find({ groupId: req.params.id }).populate("payer receiver");
    res.json(txs);
  } catch (err) {
    next(err);
  }
});

// ----------------------- Settlements ------------------------
app.get("/groups/:id/settlements", async (req, res, next) => {
  try {
    const group = await Group.findById(req.params.id).populate("members");
    if (!group) {
      const err = new Error("Group not found");
      err.statusCode = 404;
      throw err;
    }

    const expenses = await Expense.find({ groupId: group._id });
    const transactions = await Transaction.find({ groupId: group._id });

    const memberIds = group.members.map((m) => String(m._id));
    const balances = Object.fromEntries(memberIds.map((id) => [id, 0]));

    // Compute balances from expenses
    for (const ex of expenses) {
      const n = ex.splitBetween.length;
      const share = ex.amount / (n || 1);
      // payer gets credit of full amount
      balances[String(ex.paidBy)] += ex.amount;
      // everyone owes their share
      for (const uid of ex.splitBetween) {
        balances[String(uid)] -= share;
      }
    }

    // Apply transactions: payer pays amount to receiver -> payer balance increases, receiver decreases
    for (const t of transactions) {
      balances[String(t.payer)] += t.amount;
      balances[String(t.receiver)] -= t.amount;
    }

    // Build creditors and debtors lists
    const creditors = [];
    const debtors = [];
    for (const id of Object.keys(balances)) {
      const amount = balances[id];
      if (amount > 0.01) creditors.push({ id, amount });
      else if (amount < -0.01) debtors.push({ id, amount: -amount });
    }

    // Greedy settlement suggestions
    const settlements = [];
    let i = 0, j = 0;
    while (i < debtors.length && j < creditors.length) {
      const debtor = debtors[i];
      const creditor = creditors[j];
      const amt = Math.min(debtor.amount, creditor.amount);
      if (amt > 0.01) {
        settlements.push({
          from: debtor.id,
          to: creditor.id,
          amount: amt,
        });
      }
      debtor.amount -= amt;
      creditor.amount -= amt;
      if (debtor.amount <= 0.01) i += 1;
      if (creditor.amount <= 0.01) j += 1;
    }

    // Map ids to names/emails
    const userMap = Object.fromEntries(
      group.members.map((m) => [String(m._id), { name: m.name, email: m.email }])
    );

    res.json({
      balances: Object.fromEntries(
        Object.entries(balances).map(([id, amt]) => [id, { amount: amt, user: userMap[id] }])
      ),
      settlements: settlements.map((s) => ({
        from: { id: s.from, ...userMap[s.from] },
        to: { id: s.to, ...userMap[s.to] },
        amount: s.amount,
      })),
    });
  } catch (err) {
    next(err);
  }
});

// ----------------------- Chatbot ------------------------
app.post("/chatbot", async (req, res) => {
  const message = String(req.body?.message || "").toLowerCase();

  const replyFor = (msg) => {
    if (msg.includes("account") || msg.includes("create") || msg.includes("sign up")) {
      return "To create an account, click 'Get Started' and enter your name and email. It's free and quick!";
    }
    if (msg.includes("split") || msg.includes("work") || msg.includes("how")) {
      return "Create a group, add expenses, and we calculate who owes what. Settle with one click via UPI.";
    }
    if (msg.includes("group") || msg.includes("friends")) {
      return "Go to Groups, click 'Create Group', add friends' names, and start tracking!";
    }
    if (msg.includes("payment") || msg.includes("settle") || msg.includes("upi")) {
      return "We minimize transactions and provide direct UPI payment links for quick settlement.";
    }
    if (msg.includes("free") || msg.includes("cost") || msg.includes("price")) {
      return "SplitX is free to use. No hidden fees or limits.";
    }
    if (msg.includes("help") || msg.includes("support")) {
      return "Ask about accounts, splitting, groups, payments, or anything else about SplitX.";
    }
    if (msg.includes("hi") || msg.includes("hello") || msg.includes("hey")) {
      return "Hello! 👋 I'm here to help you get started with SplitX.";
    }
    return "SplitX makes expense splitting effortless. Create groups, add expenses, and settle instantly.";
  };

  res.json({ reply: replyFor(message) });
});

// ----------------------- Export expense data ------------------------
app.post("/api/export-expense-data", async (req, res) => {
  // In production, you'd email users or store the export; here we just acknowledge
  res.json({ ok: true, received: req.body || null });
});

// =======================================================
// CENTRALIZED ERROR HANDLER
// =======================================================
app.use((err, req, res, next) => {
  console.error(err.stack);
  const statusCode = err.statusCode || 500;
  const message = err.message || "An internal server error occurred.";
  res.status(statusCode).json({
    error: { message },
  });
});

// =======================================================
// START SERVER
// =======================================================
app.listen(CONFIG.PORT, () => {
  console.log(`🚀 Server live at http://localhost:${CONFIG.PORT}`);
});