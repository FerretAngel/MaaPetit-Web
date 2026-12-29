// Browser implementation of the pinned FastDeploy ORT backend contract.
// All FastDeploy detector/recognizer/pipeline and pre/postprocessors stay original.
#pragma once
#include <algorithm>
#include <array>
#include <cstring>
#include <filesystem>
#include <limits>
#include <memory>
#include <vector>
#include "fastdeploy/runtime/backends/backend.h"
#include "Resource/BrowserNNResMgr.h"

namespace fastdeploy {
class OrtBackend final : public BaseBackend {
 public:
  bool Init(const RuntimeOption& option) override {
    if (option.model_format != ModelFormat::ONNX || option.model_from_memory_
        || option.device != Device::CPU || option.model_file.empty()) {
      FDERROR << "Browser ORT expects a file-backed ONNX model and CPU tensor interface." << std::endl;
      return false;
    }
    session_ = MAA_RES_NS::BrowserClassifierSession::create(std::filesystem::path(option.model_file));
    if (!session_) return false;
    auto dims = session_->input_shape();
    input_.name = "input"; // Opaque local alias; ORT Web binds actual ONNX input name from metadata.
    input_.shape.assign(dims.begin(), dims.end());
    input_.dtype = FDDataType::FP32;
    output_.name = "output"; // Actual single output is selected by ORT Web's metadata.
    output_.dtype = FDDataType::FP32;
    initialized_ = true;
    return true;
  }
  int NumInputs() const override { return initialized_ ? 1 : 0; }
  int NumOutputs() const override { return initialized_ ? 1 : 0; }
  TensorInfo GetInputInfo(int index) override { return index == 0 ? input_ : TensorInfo{}; }
  TensorInfo GetOutputInfo(int index) override { return index == 0 ? output_ : TensorInfo{}; }
  std::vector<TensorInfo> GetInputInfos() override { return initialized_ ? std::vector<TensorInfo>{input_} : std::vector<TensorInfo>{}; }
  std::vector<TensorInfo> GetOutputInfos() override { return initialized_ ? std::vector<TensorInfo>{output_} : std::vector<TensorInfo>{}; }
  bool Infer(std::vector<FDTensor>& inputs, std::vector<FDTensor>* outputs, bool /*copy_to_fd*/ = true) override {
    if (!initialized_ || inputs.size() != 1 || !outputs) return false;
    auto& input=inputs.front();
    if (input.dtype != FDDataType::FP32 || input.shape.size() != 4 || input.device != Device::CPU || !input.Data()) return false;
    const auto shape=input.shape;
    if (std::any_of(shape.begin(), shape.end(), [](int64_t d){return d<=0;})) return false;
    if(shape[1]!=3) return false;
    // The original FastDeploy preprocessor produces the actual batch tensor,
    // including its shared padded width. Schedule independent samples through
    // the single-sample WASM mailbox, concatenate results in original order;
    // never re-run preprocessing per sample or modify model outputs.
    if (input_.shape[0] > 0 && input_.shape[0] != 1) {
      FDERROR << "The browser OCR tensor backend cannot split a fixed multi-sample model." << std::endl;
      return false;
    }
    const int64_t batch=shape[0];
    const int64_t elements=input.Numel();
    if(elements<=0 || elements%batch) return false;
    const size_t sample_count=static_cast<size_t>(elements/batch);
    const auto* data=static_cast<const float*>(input.Data());
    std::array<int64_t,4> dims{1,shape[1],shape[2],shape[3]};
    std::vector<int64_t> result_shape;
    std::vector<float> values;
    for (int64_t i=0;i<batch;++i) {
      auto begin=data+static_cast<size_t>(i)*sample_count;
      auto answer=session_->infer(std::vector<float>(begin,begin+sample_count),dims);
      if(!answer||answer->shape.empty()||answer->shape.front()!=1||answer->data.empty())return false;
      if(i==0){result_shape=answer->shape;result_shape[0]=batch;
        if(answer->data.size()>std::numeric_limits<size_t>::max()/static_cast<size_t>(batch))return false;
        values.reserve(answer->data.size()*static_cast<size_t>(batch));
      }else if(answer->shape.size()!=result_shape.size()||!std::equal(answer->shape.begin()+1,answer->shape.end(),result_shape.begin()+1))return false;
      values.insert(values.end(),answer->data.begin(),answer->data.end());
    }
    if(values.empty())return false;
    outputs->resize(1);
    auto& output=outputs->front();
    output.SetData(result_shape,FDDataType::FP32,values.data(),true);
    output.name=output_.name;
    output_.shape.assign(result_shape.begin(),result_shape.end());
    return true;
  }
 private:
  std::shared_ptr<MAA_RES_NS::BrowserClassifierSession> session_;
  TensorInfo input_, output_;
};
}  // namespace fastdeploy
