// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IWrapperRegistry} from "./interfaces/IWrapperRegistry.sol";

/// @title ParallaxCctpReceiver
/// @notice Base / EVM destination receiver for Stellar-origin Circle CCTP V2 cross-chain stock buys.
///         USDC minted by Circle CCTP V2 on Base is escrowed per `transferId` and filled through an
///         allowlisted DEX router ONLY when live `IWrapperRegistry.sharesPerToken()` proves
///         `realShares >= intent.minSharesWad`. If the floor is not met or the deadline passes,
///         `intent.owner` can permissionlessly recover 100% of their native USDC via `claimRefund`.
contract ParallaxCctpReceiver is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant WAD = 1e18;

    uint8 public constant STATUS_OPEN = 0;
    uint8 public constant STATUS_FILLED = 1;
    uint8 public constant STATUS_REFUNDED = 2;

    struct CrossChainIntent {
        address owner;
        bytes32 tickerId;
        uint128 usdcAmount;
        uint128 minSharesWad;
        uint64 deadline;
        uint32 wrapperMask;
        uint8 status;
    }

    IERC20 public immutable USDC;
    IWrapperRegistry public immutable registry;

    mapping(bytes32 transferId => CrossChainIntent) public intents;

    event IntentRegistered(
        bytes32 indexed transferId,
        address indexed owner,
        bytes32 indexed tickerId,
        uint256 usdcAmount,
        uint256 minSharesWad,
        uint64 deadline,
        uint32 wrapperMask
    );

    event IntentFilled(
        bytes32 indexed transferId,
        address indexed owner,
        address indexed wrapper,
        uint256 tokenAmount,
        uint256 unitWad,
        uint256 realSharesWad,
        uint256 usdcSpent,
        address router,
        address filler
    );

    event IntentRefunded(bytes32 indexed transferId, address indexed owner, uint256 usdcAmount);

    error BadParams();
    error IntentExists();
    error NotOpen();
    error Expired();
    error NotOwner();
    error WrapperNotAllowed();
    error RouterNotAllowed();
    error UnitPaused();
    error ShareFloorNotMet(uint256 gotSharesWad, uint256 minSharesWad);
    error RouteFailed();

    constructor(IERC20 usdc_, IWrapperRegistry registry_) {
        USDC = usdc_;
        registry = registry_;
    }

    /// @notice Register a Stellar CCTP V2 transfer intent once native USDC arrives on Base.
    ///         Pulls `usdcAmount` from `msg.sender` (keeper, CCTP forward hook, or user claim) and
    ///         escrows it exclusively under `transferId` for `owner`.
    function registerIntent(
        bytes32 transferId,
        address owner,
        bytes32 tickerId,
        uint128 usdcAmount,
        uint128 minSharesWad,
        uint64 deadline,
        uint32 wrapperMask
    ) external nonReentrant {
        if (
            transferId == bytes32(0) || owner == address(0) || usdcAmount == 0 || minSharesWad == 0
                || wrapperMask == 0 || deadline <= block.timestamp
        ) revert BadParams();
        if (intents[transferId].owner != address(0)) revert IntentExists();
        if (registry.wrapperCount(tickerId) == 0) revert BadParams();

        USDC.safeTransferFrom(msg.sender, address(this), usdcAmount);

        intents[transferId] = CrossChainIntent({
            owner: owner,
            tickerId: tickerId,
            usdcAmount: usdcAmount,
            minSharesWad: minSharesWad,
            deadline: deadline,
            wrapperMask: wrapperMask,
            status: STATUS_OPEN
        });

        emit IntentRegistered(transferId, owner, tickerId, usdcAmount, minSharesWad, deadline, wrapperMask);
    }

    /// @notice Anyone may fill an open cross-chain intent through an allowlisted router.
    ///         Reads live `sharesPerToken` on-chain from `IWrapperRegistry`, enforces `realShares >= minSharesWad`,
    ///         and delivers the real stock wrapper tokens directly to `intent.owner` (0 residual).
    function fillIntent(bytes32 transferId, uint256 wrapperIdx, address router, bytes calldata routeData)
        external
        nonReentrant
        returns (uint256 realSharesWad)
    {
        CrossChainIntent storage intent = intents[transferId];
        if (intent.owner == address(0) || intent.status != STATUS_OPEN) revert NotOpen();
        if (block.timestamp > intent.deadline) revert Expired();
        if (!registry.isRouter(router)) revert RouterNotAllowed();

        IWrapperRegistry.Wrapper memory w = registry.wrapperAt(intent.tickerId, wrapperIdx);
        if (!w.active || (intent.wrapperMask & (uint32(1) << uint8(w.issuer))) == 0) {
            revert WrapperNotAllowed();
        }
        if (registry.isPaused(w.token)) revert UnitPaused();

        uint256 unitWad = registry.sharesPerToken(w.token);
        if (unitWad == 0) revert UnitPaused();

        intent.status = STATUS_FILLED;

        uint256 payUsdc = intent.usdcAmount;
        IERC20 stock = IERC20(w.token);
        uint256 stockBefore = stock.balanceOf(intent.owner);

        USDC.forceApprove(router, payUsdc);
        (bool ok,) = router.call(routeData);
        USDC.forceApprove(router, 0);
        if (!ok) revert RouteFailed();

        uint256 stockDelta = stock.balanceOf(intent.owner) - stockBefore;
        uint8 dec = IERC20Metadata(w.token).decimals();
        realSharesWad = (stockDelta * unitWad) / (10 ** dec);

        if (realSharesWad < intent.minSharesWad) {
            revert ShareFloorNotMet(realSharesWad, intent.minSharesWad);
        }

        emit IntentFilled(
            transferId, intent.owner, w.token, stockDelta, unitWad, realSharesWad, payUsdc, router, msg.sender
        );
    }

    /// @notice Permissionless recovery: `owner` can withdraw 100% of their native USDC on Base
    ///         at any time before fill (e.g., if share floor was never met or deadline expired).
    function claimRefund(bytes32 transferId) external nonReentrant {
        CrossChainIntent storage intent = intents[transferId];
        if (intent.owner == address(0) || intent.status != STATUS_OPEN) revert NotOpen();
        if (msg.sender != intent.owner) revert NotOwner();

        intent.status = STATUS_REFUNDED;
        uint256 amt = intent.usdcAmount;
        USDC.safeTransfer(intent.owner, amt);

        emit IntentRefunded(transferId, intent.owner, amt);
    }
}
