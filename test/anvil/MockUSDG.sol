// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
// Test-only EIP-3009 token that mirrors USDG's interface: 6 decimals, EIP-712 domain ("Global Dollar","1"), transferWithAuthorization(bytes signature), authorizationState.
contract MockUSDG {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(bytes32 => bool)) public authorizationState;
    bytes32 constant TYPEHASH = keccak256("TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)");
    function DOMAIN_SEPARATOR() public view returns (bytes32) {
        return keccak256(abi.encode(keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"), keccak256("Global Dollar"), keccak256("1"), block.chainid, address(this)));
    }
    function mint(address to, uint256 v) external { balanceOf[to] += v; }
    function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes memory sig) external {
        require(block.timestamp > validAfter, "not yet valid"); require(block.timestamp < validBefore, "expired"); require(!authorizationState[from][nonce], "used");
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR(), keccak256(abi.encode(TYPEHASH, from, to, value, validAfter, validBefore, nonce))));
        require(sig.length == 65, "bad sig");
        bytes32 r; bytes32 s; uint8 v;
        assembly { r := mload(add(sig, 32)) s := mload(add(sig, 64)) v := byte(0, mload(add(sig, 96))) }
        require(ecrecover(digest, v, r, s) == from && from != address(0), "invalid signature");
        authorizationState[from][nonce] = true; require(balanceOf[from] >= value, "balance"); balanceOf[from] -= value; balanceOf[to] += value;
    }
}
