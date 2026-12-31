import { BlockList, isIP } from 'node:net'

// Use separate lists so IPv4-mapped IPv6 addresses cannot match IPv4 subnets.
const privateIPv4 = new BlockList()
privateIPv4.addSubnet('10.0.0.0', 8)
privateIPv4.addSubnet('172.16.0.0', 12)
privateIPv4.addSubnet('192.168.0.0', 16)
const privateIPv6 = new BlockList()
privateIPv6.addSubnet('fc00::', 7, 'ipv6')

export function allowAddress(address: string) {
  return isIP(address) === 6 ? privateIPv6.check(address, 'ipv6') : privateIPv4.check(address)
}
