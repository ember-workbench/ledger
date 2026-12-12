# frozen_string_literal: true

module Ledger
  # Deterministic message IDs. A process and a clock give each command a name-based UUID
  # (version 5), so a second run of the same step sends the same ID, and the runtime replays it
  # (idempotence check 1). The IDs are the same in each language.
  module Ids
    NAMESPACE = "5d34d73d-8361-5ddc-a555-1b104520fee1"

    # The version 5 UUID of a name in the Ledger namespace.
    def self.uuid5(name, namespace: NAMESPACE)
      bytes = Digest::SHA1.digest([namespace.delete("-")].pack("H*") + name.to_s).bytes.first(16)
      bytes[6] = (bytes[6] & 0x0f) | 0x50
      bytes[8] = (bytes[8] & 0x3f) | 0x80
      hex = bytes.pack("C*").unpack1("H*")
      [hex[0, 8], hex[8, 4], hex[12, 4], hex[16, 4], hex[20, 12]].join("-")
    end
  end
end
