// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IERC20Minimal {
    function transfer(address to, uint256 value) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

/// @title SpendingVault — 에이전트 자금을 담는 체인 위 한도 금고
/// @notice 주인(owner)이 넣어 둔 토큰을 에이전트 키가 정해진 한도 안에서만 꺼내 쓸 수 있다.
///         맥의 signer가 지키는 오프체인 정책 아래에 두는 두 번째 울타리다: signer나 에이전트 키가
///         뚫려도 체인이 1회 한도·하루 한도·허용 판매처·정지 상태를 다시 확인한다.
/// @dev    - 에이전트는 spend 하나만 부를 수 있다. 한도·허용 목록·정지·에이전트 교체·인출은 주인만.
///         - 하루 = UTC 기준 block.timestamp / 1 days. 날이 바뀌면 사용액이 0으로 돌아간다.
///         - HSP 결제 흐름과는 연결하지 않는다. 기존 데모의 결제 경로는 그대로다.
contract SpendingVault {
    address public immutable owner;
    IERC20Minimal public immutable token;

    address public agent;
    uint256 public perTxLimit;
    uint256 public dailyLimit;
    bool public paused;
    /// @notice true면 allowedPayee에 있는 주소로만 보낼 수 있다
    bool public allowlistEnabled;
    mapping(address payee => bool) public allowedPayee;

    /// @notice 마지막으로 쓴 날(UTC day index)과 그날 쓴 합계
    uint256 public spentDay;
    uint256 public spentToday;

    event Spent(address indexed agent, address indexed to, uint256 amount, uint256 spentToday);
    event LimitsChanged(uint256 perTxLimit, uint256 dailyLimit);
    event AgentChanged(address indexed agent);
    event PayeeSet(address indexed payee, bool allowed);
    event AllowlistToggled(bool enabled);
    event Paused();
    event Unpaused();
    event Withdrawn(address indexed to, uint256 amount);

    error NotOwner();
    error NotAgent();
    error VaultPaused();
    error ZeroAddress();
    error ZeroAmount();
    error OverPerTxLimit(uint256 amount, uint256 perTxLimit);
    error OverDailyLimit(uint256 amount, uint256 spentToday, uint256 dailyLimit);
    error PayeeNotAllowed(address payee);
    error TransferFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address owner_, address token_, address agent_, uint256 perTxLimit_, uint256 dailyLimit_) {
        if (owner_ == address(0) || token_ == address(0) || agent_ == address(0)) revert ZeroAddress();
        owner = owner_;
        token = IERC20Minimal(token_);
        agent = agent_;
        perTxLimit = perTxLimit_;
        dailyLimit = dailyLimit_;
        emit AgentChanged(agent_);
        emit LimitsChanged(perTxLimit_, dailyLimit_);
    }

    // ── 에이전트 ───────────────────────────────────────────────

    /// @notice 에이전트가 한도 안에서 토큰을 보낸다
    function spend(address to, uint256 amount) external {
        if (msg.sender != agent) revert NotAgent();
        if (paused) revert VaultPaused();
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (allowlistEnabled && !allowedPayee[to]) revert PayeeNotAllowed(to);
        if (amount > perTxLimit) revert OverPerTxLimit(amount, perTxLimit);

        uint256 today = block.timestamp / 1 days;
        uint256 spent = spentDay == today ? spentToday : 0;
        if (spent + amount > dailyLimit) revert OverDailyLimit(amount, spent, dailyLimit);
        spentDay = today;
        spentToday = spent + amount;

        emit Spent(msg.sender, to, amount, spent + amount);
        _transfer(to, amount);
    }

    /// @notice 오늘 더 쓸 수 있는 양 (정지 중이면 0)
    function remainingToday() external view returns (uint256) {
        if (paused) return 0;
        uint256 spent = spentDay == block.timestamp / 1 days ? spentToday : 0;
        return spent >= dailyLimit ? 0 : dailyLimit - spent;
    }

    // ── 주인 ──────────────────────────────────────────────────

    function setLimits(uint256 perTxLimit_, uint256 dailyLimit_) external onlyOwner {
        perTxLimit = perTxLimit_;
        dailyLimit = dailyLimit_;
        emit LimitsChanged(perTxLimit_, dailyLimit_);
    }

    function setAgent(address agent_) external onlyOwner {
        if (agent_ == address(0)) revert ZeroAddress();
        agent = agent_;
        emit AgentChanged(agent_);
    }

    function setPayee(address payee, bool allowed) external onlyOwner {
        allowedPayee[payee] = allowed;
        emit PayeeSet(payee, allowed);
    }

    function setAllowlistEnabled(bool enabled) external onlyOwner {
        allowlistEnabled = enabled;
        emit AllowlistToggled(enabled);
    }

    function pause() external onlyOwner {
        paused = true;
        emit Paused();
    }

    function unpause() external onlyOwner {
        paused = false;
        emit Unpaused();
    }

    /// @notice 주인은 정지 여부·한도와 상관없이 자금을 회수할 수 있다
    function withdraw(address to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        emit Withdrawn(to, amount);
        _transfer(to, amount);
    }

    function _transfer(address to, uint256 amount) private {
        (bool ok, bytes memory ret) = address(token).call(abi.encodeCall(IERC20Minimal.transfer, (to, amount)));
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TransferFailed();
    }
}
