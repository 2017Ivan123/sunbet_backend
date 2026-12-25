// repositories/transaction/transaction.repository.js
const Transaction = require('../../models/transaction/transaction.model');
const DepositRequest = require('../../models/deposit/depositRequest.model');
const User = require('../../models/user/user.model');
const { Op } = require('sequelize');

// Tengeneza transaction mpya (inatumika kwenye deposit, withdraw, n.k.)
const createTransaction = async (data, transaction = null) => {
  return await Transaction.create(data, { transaction });
};

// ============ DEPOSITS (PROCESSING na ADMIN UTAZAMO) ============
// Inarudisha DEPOSIT transactions kila hali (SUCCESS/FAILED/PENDING) pamoja na
// taarifa za user, inakidhi 'completed na not completed' kwa admin dashboard.
const findDepositTransactions = async ({
  status = null,
  search = '',
  limit = 50,
  offset = 0
} = {}) => {
  const where = { type: 'DEPOSIT' };

  if (status && status !== 'ALL') {
    where.status = status;
  }

  if (search) {
    where[Op.or] = [
      { reference: { [Op.like]: `%${search}%` } },
      { description: { [Op.like]: `%${search}%` } },
      { '$user.phone_number$': { [Op.like]: `%${search}%` } }
    ];
  }

  return await Transaction.findAndCountAll({
    where,
    include: [{
      model: User,
      as: 'user',
      attributes: ['id', 'phone_number', 'role', 'status']
    }],
    limit,
    offset,
    distinct: true,
    subQuery: false,
    order: [['createdAt', 'DESC']]
  });
};

// Badilisha status ya deposit (SUCCESS/FAILED/PENDING) - na opcjonali crediting
const updateDepositStatus = async (id, status, transaction = null) => {
  const [updatedRows] = await Transaction.update(
    { status },
    { where: { id, type: 'DEPOSIT' }, transaction }
  );
  return updatedRows > 0;
};

const findDepositById = async (id, transaction = null) => {
  return await Transaction.findOne({
    where: { id, type: 'DEPOSIT' },
    include: [{
      model: User,
      as: 'user',
      attributes: ['id', 'phone_number', 'role', 'status', 'balance']
    }],
    transaction,
    // Lock the deposit row when called inside a DB transaction so two
    // concurrent confirm requests cannot credit the same customer twice.
    lock: transaction ? transaction.LOCK.UPDATE : undefined
  });
};

const roundMoney = (value) => parseFloat(Number(value || 0).toFixed(2));

// Customer deposits za gateway/auto zinaingia kwenye tables mbili:
//   1) deposit_requests -> kiasi halisi alichotuma mteja (principal)
//   2) transactions     -> wallet ledger (principal + bonus, na inaweza kuwa
//                          na duplicate rows kutoka webhook/retry za zamani)
// Kwa hiyo tusisum `transactions` moja kwa moja kwenye stats za deposits,
// vinginevyo bonus/duplicates zinaonekana kama deposits za ziada (x2).
// Tunatumia deposit_requests (confirmed) kama source moja kwa customer deposits,
// kisha tunaongeza manual/admin deposits ambazo hazina deposit_request.
const AUTO_DEPOSIT_DESCRIPTION_PREFIXES = ['Auto deposit', 'Deposit TZS '];

const buildManualDepositWhere = (dateWhere = {}) => ({
  type: 'DEPOSIT',
  status: 'SUCCESS',
  ...dateWhere,
  [Op.or]: [
    { description: { [Op.is]: null } },
    {
      [Op.and]: AUTO_DEPOSIT_DESCRIPTION_PREFIXES.map((prefix) => ({
        description: { [Op.notLike]: `${prefix}%` }
      }))
    }
  ]
});

const getActualDepositsSum = async ({ dayStart = null, dayEnd = null } = {}) => {
  const hasRange = Boolean(dayStart || dayEnd);
  const range = {};
  if (dayStart) range[Op.gte] = dayStart;
  if (dayEnd) range[Op.lt] = dayEnd;

  const requestWhere = { status: 'CONFIRMED' };
  const txnDateWhere = {};
  if (hasRange) {
    requestWhere[Op.or] = [
      { confirmed_at: range },
      { confirmed_at: { [Op.is]: null }, createdAt: range }
    ];
    txnDateWhere.createdAt = range;
  }

  const [autoDeposits, manualDeposits] = await Promise.all([
    DepositRequest.sum('amount', { where: requestWhere }),
    Transaction.sum('amount', { where: buildManualDepositWhere(txnDateWhere) })
  ]);

  return roundMoney(Number(autoDeposits || 0) + Number(manualDeposits || 0));
};

const getDepositStats = async () => {
  const [completed, pending, failed, total] = await Promise.all([
    Transaction.count({ where: { type: 'DEPOSIT', status: 'SUCCESS' } }),
    Transaction.count({ where: { type: 'DEPOSIT', status: 'PENDING' } }),
    Transaction.count({ where: { type: 'DEPOSIT', status: 'FAILED' } }),
    getActualDepositsSum()
  ]);
  return { completed, pending, failed, total };
};

// Dashboard: deposits/withdrawals ya leo + pending deposits
const getTransactionStats = async (dayStart) => {
  let dayEnd = null;
  if (dayStart) {
    dayEnd = new Date(dayStart.getTime());
    dayEnd.setDate(dayEnd.getDate() + 1);
  }

  const whereToday = dayStart ? { createdAt: { [Op.gte]: dayStart, [Op.lt]: dayEnd } } : {};

  const [depositsToday, withdrawalsToday, pendingDeposits, totalDeposited] = await Promise.all([
    getActualDepositsSum({ dayStart, dayEnd }),
    Transaction.sum('amount', { where: { type: 'WITHDRAWAL', status: 'SUCCESS', ...whereToday } }),
    Transaction.count({ where: { type: 'DEPOSIT', status: 'PENDING' } }),
    getActualDepositsSum()
  ]);

  return {
    depositsToday,
    withdrawalsToday: roundMoney(withdrawalsToday),
    pendingDeposits: pendingDeposits || 0,
    totalDeposited
  };
};

module.exports = {
  createTransaction,
  findDepositTransactions,
  updateDepositStatus,
  findDepositById,
  getDepositStats,
  getTransactionStats
};