// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ParallaxCctpReceiver} from "../src/ParallaxCctpReceiver.sol";
import {IWrapperRegistry} from "../src/interfaces/IWrapperRegistry.sol";

contract MockToken is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory n, string memory s, uint8 dec_) ERC20(n, s) {
        _dec = dec_;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amt) external {
        _mint(to, amt);
    }
}

contract MockRegistry is IWrapperRegistry {
    mapping(bytes32 => Wrapper[]) public list;
    mapping(address => bool) public routers;
    mapping(address => uint256) public units;
    mapping(address => bool) public paused;

    function addWrapper(bytes32 tickerId, address token, Issuer issuer, uint256 unitWad) external {
        list[tickerId].push(Wrapper({token: token, issuer: issuer, instantOnly: false, active: true}));
        units[token] = unitWad;
    }

    function setRouter(address r, bool ok) external {
        routers[r] = ok;
    }

    function setUnit(address token, uint256 unitWad) external {
        units[token] = unitWad;
    }

    function wrapperCount(bytes32 tickerId) external view returns (uint256) {
        return list[tickerId].length;
    }

    function wrapperAt(bytes32 tickerId, uint256 index) external view returns (Wrapper memory) {
        return list[tickerId][index];
    }

    function isRouter(address router) external view returns (bool) {
        return routers[router];
    }

    function sharesPerToken(address token) external view returns (uint256) {
        return units[token];
    }

    function isPaused(address token) external view returns (bool) {
        return paused[token];
    }
}

contract MockSwapRouter {
    MockToken public immutable usdc;
    MockToken public immutable stock;
    uint256 public tokensPer100Usdc; // in 18-dec stock units per 100e6 USDC

    constructor(MockToken usdc_, MockToken stock_, uint256 rate_) {
        usdc = usdc_;
        stock = stock_;
        tokensPer100Usdc = rate_;
    }

    function swap(address recipient, uint256 usdcIn) external {
        usdc.transferFrom(msg.sender, address(this), usdcIn);
        uint256 out = (usdcIn * tokensPer100Usdc) / 100e6;
        stock.transfer(recipient, out);
    }
}

contract ParallaxCctpReceiverTest is Test {
    MockToken usdc;
    MockToken bNvda;
    MockRegistry registry;
    MockSwapRouter router;
    ParallaxCctpReceiver receiver;

    address owner = address(0xB0B);
    bytes32 constant NVDA = keccak256("NVDA");

    function setUp() public {
        usdc = new MockToken("USD Coin", "USDC", 6);
        bNvda = new MockToken("Backed NVDA", "bNVDA", 18);
        registry = new MockRegistry();
        router = new MockSwapRouter(usdc, bNvda, 2e18); // 2 bNVDA per 100 USDC ($50/share mock)
        receiver = new ParallaxCctpReceiver(IERC20(address(usdc)), IWrapperRegistry(address(registry)));

        registry.addWrapper(NVDA, address(bNvda), IWrapperRegistry.Issuer.BSTOCKS, 1e18);
        registry.setRouter(address(router), true);
        bNvda.mint(address(router), 1_000e18);
    }

    function test_fillIntentDeliversRealSharesAndZeroResidual() public {
        bytes32 tid = keccak256("stellar-tx-1");
        usdc.mint(address(this), 200e6);
        usdc.approve(address(receiver), 200e6);

        receiver.registerIntent(tid, owner, NVDA, 200e6, 4e18, uint64(block.timestamp + 1 hours), 1);

        bytes memory routeData = abi.encodeWithSelector(MockSwapRouter.swap.selector, owner, 200e6);
        uint256 shares = receiver.fillIntent(tid, 0, address(router), routeData);

        assertEq(shares, 4e18);
        assertEq(bNvda.balanceOf(owner), 4e18);
        assertEq(usdc.balanceOf(address(receiver)), 0);
    }

    function test_shareFloorRefusalAndPermissionlessUsdcRefund() public {
        bytes32 tid = keccak256("stellar-tx-2");
        usdc.mint(address(this), 200e6);
        usdc.approve(address(receiver), 200e6);

        receiver.registerIntent(tid, owner, NVDA, 200e6, 4e18, uint64(block.timestamp + 1 hours), 1);

        // Multiplier drops to 0.8x -> 4 tokens only equal 3.2 real shares < 4.0 floor!
        registry.setUnit(address(bNvda), 0.8e18);

        bytes memory routeData = abi.encodeWithSelector(MockSwapRouter.swap.selector, owner, 200e6);
        vm.expectRevert(abi.encodeWithSelector(ParallaxCctpReceiver.ShareFloorNotMet.selector, 3.2e18, 4e18));
        receiver.fillIntent(tid, 0, address(router), routeData);

        // Owner recovers 100% of native USDC permissionlessly on Base
        vm.prank(owner);
        receiver.claimRefund(tid);
        assertEq(usdc.balanceOf(owner), 200e6);
        assertEq(usdc.balanceOf(address(receiver)), 0);
    }
}
