import Foundation
import Metal

// A headless external compute load, with no fullscreen signal.
guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue() else {
    print("Metal device unavailable")
    exit(0)
}
let source = """
#include <metal_stdlib>
using namespace metal;
kernel void bench(device float *data [[buffer(0)]], uint i [[thread_position_in_grid]]) {
    float x = float(i);
    for (uint j = 0; j < 1024; j++) x = sin(x) + 0.3f;
    data[i] = x;
}
"""
let function = try device.makeLibrary(source: source, options: nil).makeFunction(name: "bench")!
let pipeline = try device.makeComputePipelineState(function: function)
let buffer = device.makeBuffer(length: 1024 * 1024, options: .storageModePrivate)!
let deadline = ProcessInfo.processInfo.systemUptime + 14
var completed = 0
while ProcessInfo.processInfo.systemUptime < deadline {
    autoreleasepool {
        let command = queue.makeCommandBuffer()!
        let encoder = command.makeComputeCommandEncoder()!
        encoder.setComputePipelineState(pipeline)
        encoder.setBuffer(buffer, offset: 0, index: 0)
        encoder.dispatchThreadgroups(MTLSize(width: 1024, height: 1, depth: 1),
                                     threadsPerThreadgroup: MTLSize(width: 256, height: 1, depth: 1))
        encoder.endEncoding()
        command.commit()
        command.waitUntilCompleted()
        precondition(command.status == .completed)
        completed += 1
    }
}
print("Completed Metal buffers: \(completed)")
